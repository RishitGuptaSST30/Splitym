import json
import threading
import unittest
from datetime import timedelta
from http.client import HTTPConnection
from http.cookies import SimpleCookie
from unittest.mock import patch

import server
import test_upi


class Client:
    def __init__(self, port):
        self.port = port
        self.token = ''

    def request(self, path, payload=None, *, active_member=None):
        conn = HTTPConnection('127.0.0.1', self.port, timeout=5)
        headers = {'Cookie': f'{server.COOKIE}={self.token}'} if self.token else {}
        if active_member is not None:
            headers['X-Splitym-Member'] = str(active_member)
        try:
            if payload is None:
                conn.request('GET', f'/api/{path}', headers=headers)
            else:
                headers['Content-Type'] = 'application/json'
                conn.request('POST', f'/api/{path}', json.dumps(payload), headers)
            response = conn.getresponse()
            if response.getheader('Set-Cookie'):
                self.token = SimpleCookie(response.getheader('Set-Cookie'))[server.COOKIE].value
            return response.status, json.loads(response.read())
        finally:
            conn.close()


class GroupApiTests:
    credentials = {'name': 'Alice', 'password': 'test-pass-123'}

    def setUp(self):
        self.configure_database()
        server.init_db()
        self.httpd = server.ThreadingHTTPServer(('127.0.0.1', 0), test_upi.QuietHandler)
        self.addCleanup(self.httpd.server_close)
        worker = threading.Thread(target=self.httpd.serve_forever, kwargs={'poll_interval': 0.01}, daemon=True)
        worker.start()
        self.addCleanup(worker.join, 5)
        self.addCleanup(self.httpd.shutdown)
        self.alice = Client(self.httpd.server_port)
        self.bob = Client(self.httpd.server_port)
        self.assertEqual(self.alice.request('create', {'group': 'Friends', **self.credentials})[0], 200)
        self.friends = self.state(self.alice)['group']

    def state(self, client):
        status, state = client.request('state')
        self.assertEqual(status, 200)
        return state

    def group_names(self, client):
        return [group['name'] for group in self.state(client)['groups']]

    def test_manual_reminders_use_the_current_group_and_each_debtors_balance(self):
        charlie, dana = (Client(self.httpd.server_port) for _ in range(2))
        for client, name in ((self.bob, 'Bob'), (charlie, 'Charlie'), (dana, 'Dana')):
            self.assertEqual(client.request('join', {
                'code': self.friends['code'], 'name': name, 'password': f'{name.lower()}-test-pass',
            })[0], 200)
        alice = self.state(self.alice)['me']
        bob = self.state(self.bob)['me']
        charlie_id = self.state(charlie)['me']
        old_date = (server.now() - timedelta(days=60)).isoformat()
        payment = {'method': 'cash', 'occurred_at': old_date}
        expense = {**payment, 'reason': 'Groceries', 'split_mode': 'custom',
                   'shares': {str(bob): 1200, str(charlie_id): 800}, 'amount': 2000}
        status, ticket = self.alice.request('expenses', {**expense, 'request_key': 'reminder-test-expense'})
        self.assertEqual(status, 200)
        self.assertEqual(self.alice.request('reminders', {}), (200, {'sent': 0}))
        self.assertEqual(self.alice.request(f"expenses/{ticket['id']}/approve", {})[0], 200)
        self.assertEqual(self.state(self.alice)['entries'], [])
        self.assertEqual(self.state(self.bob)['notifications'], [])
        self.assertEqual(self.alice.request('reminders', {}), (200, {'sent': 2}))
        bob_notice, = self.state(self.bob)['notifications']
        charlie_notice, = self.state(charlie)['notifications']
        self.assertEqual((bob_notice['sender_id'], bob_notice['amount'], bool(bob_notice['unread'])), (alice, 1200, True))
        self.assertEqual(charlie_notice['amount'], 800)
        self.assertEqual(self.state(dana)['notifications'], [])
        self.assertEqual(self.state(self.alice)['notifications'], [])
        self.assertEqual(self.bob.request('notifications/read', {'ids': [charlie_notice['id']]}), (200, {}))
        self.assertTrue(self.state(charlie)['notifications'][0]['unread'])

        status, _ = self.bob.request('settlements', {**payment, 'recipient': alice, 'amount': 200,
                                                     'request_key': 'reminder-test-repayment'})
        self.assertEqual(status, 200)
        self.assertEqual(self.alice.request('reminders', {}), (200, {'sent': 2}))
        self.assertEqual(self.bob.request('notifications/read', {'ids': [bob_notice['id']]}), (200, {}))
        replacement, = self.state(self.bob)['notifications']
        self.assertEqual(replacement['amount'], 1000)
        self.assertTrue(replacement['unread'])

        self.assertEqual(self.bob.request('create', {'group': 'Trip'})[0], 200)
        self.assertEqual(self.state(self.bob)['notifications'], [])
        self.assertEqual(self.bob.request('notifications/read', {'ids': [replacement['id']]}, active_member=bob)[0], 409)
        self.assertEqual(self.bob.request('groups/switch', {'group_id': self.friends['id']})[0], 200)
        self.assertTrue(self.state(self.bob)['notifications'][0]['unread'])
        self.assertEqual(self.bob.request('notifications/read', {'ids': [replacement['id']]}), (200, {}))
        self.assertFalse(self.state(self.bob)['notifications'][0]['unread'])
        self.assertEqual(self.alice.request('reminders', {}), (200, {'sent': 2}))
        self.assertEqual([bool(item['unread']) for item in self.state(self.bob)['notifications']], [True, False])

    def test_activity_ages_out_while_balances_remain_settleable(self):
        self.assertEqual(self.bob.request('join', {
            'code': self.friends['code'], 'name': 'Bob', 'password': 'test-pass-456',
        })[0], 200)
        alice = self.state(self.alice)['me']
        bob = self.state(self.bob)['me']
        clock = patch.object(server, 'now', return_value=server.now().replace(second=0, microsecond=0))
        current_time = clock.start()
        self.addCleanup(clock.stop)
        today = current_time.return_value
        boundary = today - timedelta(days=45)

        def expense(amount, date, key, *, approve=True):
            status, ticket = self.alice.request('expenses', {
                'amount': amount, 'occurred_at': date.isoformat(), 'request_key': key,
                'reason': 'Groceries', 'method': 'cash', 'split_mode': 'equal', 'shares': {str(bob): 0},
            })
            self.assertEqual(status, 200)
            if approve:
                self.assertEqual(self.alice.request(f"expenses/{ticket['id']}/approve", {})[0], 200)
            return ticket['id']

        old = boundary - timedelta(minutes=1)
        expense(1200, old, 'test-history-old-expense')
        recent = expense(300, boundary, 'test-history-boundary')
        draft = expense(500, old, 'test-history-old-draft', approve=False)
        state = self.state(self.alice)
        self.assertEqual([entry['id'] for entry in state['entries']], [recent, draft])
        self.assertEqual(state['balances'][str(bob)], 1500)
        self.assertNotIn('reminder', state)
        self.assertEqual(self.alice.request('reminder', {})[0], 404)
        self.assertEqual([entry['id'] for entry in self.state(self.bob)['entries']], [recent])

        current_time.return_value = today + timedelta(minutes=1)
        self.assertEqual(self.state(self.bob)['entries'], [])
        self.assertEqual(self.state(self.bob)['balances'][str(alice)], -1500)
        status, settlement = self.bob.request('settlements', {
            'amount': 1500, 'method': 'cash', 'occurred_at': today.isoformat(), 'recipient': alice,
            'request_key': 'test-history-settlement',
        })
        self.assertEqual(status, 200)
        state = self.state(self.alice)
        self.assertEqual([entry['id'] for entry in state['entries']], [settlement['id'], draft])
        self.assertEqual(state['balances'][str(bob)], 0)
        self.assertEqual(self.state(self.bob)['balances'][str(alice)], 0)

    def test_existing_session_survives_schema_upgrade(self):
        before = self.state(self.alice)
        with server.database(write=True) as db:
            db.execute('DROP INDEX members_account_group')
            db.execute('DROP INDEX members_account')
            db.execute('ALTER TABLE sessions DROP COLUMN active_member_id')
            db.execute('ALTER TABLE members DROP COLUMN left_at')
            db.execute('ALTER TABLE members DROP COLUMN account_id')
        server.init_db()
        server.init_db()
        self.assertEqual(self.state(self.alice), before)

    def test_create_join_switch_and_sign_in_again(self):
        token = self.alice.token
        old_member = self.state(self.alice)['me']
        self.assertEqual(self.alice.request('create', {'group': 'Trip'})[0], 200)
        trip = self.state(self.alice)['group']
        self.assertEqual(self.group_names(self.alice), ['Friends', 'Trip'])
        self.assertEqual(self.alice.token, token)
        self.assertEqual(self.alice.request('upi', {'upi_id': 'alice@bank'}, active_member=old_member)[0], 409)

        self.bob.request('create', {'group': 'Hostel', 'name': 'Bob', 'password': 'test-pass-456'})
        hostel = self.state(self.bob)['group']
        self.assertEqual(self.alice.request('groups/switch', {'group_id': hostel['id']})[0], 404)
        self.assertEqual(self.alice.request('groups/leave', {'group_id': hostel['id']})[0], 404)
        self.assertEqual(self.alice.request('join', {'code': hostel['code']})[0], 200)
        self.assertEqual(self.alice.request('join', {'code': hostel['code']})[0], 200)
        self.assertEqual(self.group_names(self.alice), ['Friends', 'Trip', 'Hostel'])
        self.assertEqual(self.state(self.bob)['groups'][0]['member_count'], 2)
        self.assertEqual(self.alice.request('groups/switch', {'group_id': self.friends['id']})[0], 200)
        self.assertEqual(self.state(self.alice)['me'], old_member)
        self.assertEqual(self.state(self.alice)['balances'], {})

        self.alice.request('logout', {})
        server.init_db()
        self.assertEqual(self.alice.request('login', {'code': trip['code'], **self.credentials})[0], 200)
        self.assertEqual(self.state(self.alice)['group']['id'], trip['id'])
        self.assertEqual(self.group_names(self.alice), ['Friends', 'Trip', 'Hostel'])

    def test_link_existing_memberships_requires_their_password(self):
        self.bob.request('create', {'group': 'Travel', 'name': 'Bob', 'password': 'test-pass-456'})
        travel = self.state(self.bob)['group']
        self.bob.request('create', {'group': 'Dinner'})
        login = {'code': travel['code'], 'name': 'Bob', 'password': 'wrong-password'}
        self.assertEqual(self.alice.request('login', login)[0], 401)
        self.assertEqual(self.group_names(self.alice), ['Friends'])
        login['password'] = 'test-pass-456'
        self.assertEqual(self.alice.request('login', login)[0], 200)
        self.assertEqual(self.group_names(self.alice), ['Friends', 'Travel', 'Dinner'])
        self.assertEqual(self.state(self.bob), {'me': None})
        self.assertEqual(self.bob.request('login', login)[0], 200)
        self.assertEqual(self.group_names(self.bob), ['Friends', 'Travel', 'Dinner'])

    def test_leave_preserves_the_ledger_and_removes_access(self):
        friend_id, code = self.friends['id'], self.friends['code']
        self.bob.request('join', {'code': code, 'name': 'Bob', 'password': 'test-pass-456'})
        bob = self.state(self.bob)['me']
        alice = self.state(self.alice)['me']
        expense = {'amount': 1200, 'method': 'online', 'occurred_at': server.now().isoformat(),
                   'reason': 'Dinner', 'split_mode': 'equal', 'shares': {str(bob): 0},
                   'request_key': 'test-group-ledger-1'}
        status, approved = self.alice.request('expenses', expense)
        self.assertEqual(status, 200)
        self.assertEqual(self.alice.request(f"expenses/{approved['id']}/approve", {})[0], 200)
        status, draft = self.alice.request('expenses', {**expense, 'request_key': 'test-group-ledger-2'})
        self.assertEqual(status, 200)
        self.assertEqual(self.bob.request('groups/leave', {'group_id': friend_id})[0], 200)
        self.assertEqual(self.bob.request('groups/leave', {'group_id': friend_id})[0], 200)
        self.assertIsNone(self.state(self.bob)['me'])
        self.assertEqual(self.group_names(self.bob), [])
        self.assertEqual(self.bob.request('groups/switch', {'group_id': friend_id})[0], 404)
        self.assertEqual(self.bob.request('upi', {'upi_id': 'bob@bank'}, active_member=bob)[0], 409)
        state = self.state(self.alice)
        self.assertEqual([row['id'] for row in state['members'] if row['active']], [alice])
        self.assertEqual(state['balances'][str(bob)], 1200)
        self.assertEqual(state['groups'][0]['member_count'], 1)
        self.assertEqual(self.alice.request(f"expenses/{draft['id']}/approve", {})[0], 409)
        self.assertEqual(self.alice.request('expenses', {**expense, 'request_key': 'test-group-ledger-3'})[0], 400)
        self.assertEqual(self.bob.request('create', {'group': 'New group'})[0], 200)
        self.assertEqual(self.group_names(self.bob), ['New group'])
        signed_out = Client(self.httpd.server_port)
        self.assertEqual(signed_out.request('login', {'code': code, 'name': 'Bob', 'password': 'test-pass-456'})[0], 403)
        self.assertEqual(self.bob.request('join', {'code': code})[0], 200)
        self.assertEqual(self.state(self.bob)['me'], bob)
        self.assertEqual(self.state(self.bob)['balances'][str(alice)], -1200)


class SQLiteGroupTests(GroupApiTests, unittest.TestCase):
    configure_database = test_upi.SQLiteUpiTests.configure_database


@unittest.skipUnless(test_upi.POSTGRES_TEST_URL and server.psycopg, 'Set SPLITYM_TEST_POSTGRES_URL and install psycopg')
class PostgresGroupTests(GroupApiTests, unittest.TestCase):
    configure_database = test_upi.PostgresUpiTests.configure_database
