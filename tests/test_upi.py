import io
import json
import os
import tempfile
import threading
import unittest
import uuid
from contextlib import redirect_stdout
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch

import server


POSTGRES_TEST_URL = os.environ.get('SPLITYM_TEST_POSTGRES_URL')


class QuietHandler(server.Handler):
    def log_message(self, *_args):
        pass


class UpiApiTests:
    def setUp(self):
        self.configure_database()
        server.init_db()
        with server.database(write=True) as db:
            # Recreate a database from before the UPI field was introduced.
            db.execute('ALTER TABLE members DROP COLUMN upi_id')
            group = server.add_group(db, 'Hostel')
            self.alice = server.add_member(db, group, 'Alice', 'unused')
            self.bob = server.add_member(db, group, 'Bob', 'unused')
            other_group = server.add_group(db, 'Another hostel')
            self.eve = server.add_member(db, other_group, 'Eve', 'unused')
            self.tokens = {member: server.new_session(db, member, '') for member in (self.alice, self.bob, self.eve)}
        server.init_db()
        server.init_db()

        self.httpd = server.ThreadingHTTPServer(('127.0.0.1', 0), QuietHandler)
        self.addCleanup(self.httpd.server_close)
        worker = threading.Thread(target=self.httpd.serve_forever, kwargs={'poll_interval': 0.01}, daemon=True)
        worker.start()
        self.addCleanup(worker.join, 5)
        self.addCleanup(self.httpd.shutdown)

    def request(self, path, *, member=None, payload=None):
        connection = HTTPConnection('127.0.0.1', self.httpd.server_port, timeout=5)
        headers = {'Cookie': f'{server.COOKIE}={self.tokens[member]}'} if member is not None else {}
        try:
            if payload is None:
                connection.request('GET', path, headers=headers)
            else:
                headers['Content-Type'] = 'application/json'
                connection.request('POST', path, json.dumps(payload), headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()

    def member_upis(self, member):
        status, state = self.request('/api/state', member=member)
        self.assertEqual(status, 200)
        return {row['id']: row['upi_id'] for row in state['members']}

    def test_save_edit_and_scope_to_signed_in_member(self):
        self.assertEqual(self.request('/api/state'), (200, {'me': None}))
        self.assertEqual(self.request('/api/upi', payload={'upi_id': 'alice@bank'})[0], 401)
        self.assertEqual(self.member_upis(self.alice), {self.alice: None, self.bob: None})

        status, result = self.request('/api/upi', member=self.alice, payload={'upi_id': '  Alice.01@okBank  '})
        self.assertEqual((status, result), (200, {'upi_id': 'Alice.01@okBank'}))
        self.assertEqual(self.member_upis(self.bob), {self.alice: 'Alice.01@okBank', self.bob: None})
        self.assertEqual(self.member_upis(self.eve), {self.eve: None})

        status, result = self.request('/api/upi', member=self.alice,
                                      payload={'upi_id': 'alice_new-1@bank2', 'member_id': self.bob})
        self.assertEqual((status, result), (200, {'upi_id': 'alice_new-1@bank2'}))
        server.init_db()
        self.assertEqual(self.member_upis(self.alice), {self.alice: 'alice_new-1@bank2', self.bob: None})

    def test_reject_invalid_values_without_changing_saved_id(self):
        self.assertEqual(self.request('/api/upi', member=self.alice, payload={'upi_id': 'alice@bank'})[0], 200)
        invalid = (None, 42, '', '   ', 'alice', '@bank', 'alice@', 'alice @bank', 'a@b@c', 'a@b/c',
                   'a' * 124 + '@bank')
        for value in invalid:
            with self.subTest(value=value):
                status, result = self.request('/api/upi', member=self.alice, payload={'upi_id': value})
                self.assertEqual(status, 400)
                self.assertIn('UPI ID', result['error'])
        self.assertEqual(self.member_upis(self.alice)[self.alice], 'alice@bank')


class SQLiteUpiTests(UpiApiTests, unittest.TestCase):
    def configure_database(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        patcher = patch.multiple(server, DB=Path(temp.name, 'test.sqlite3'), DATABASE_URL=None)
        patcher.start()
        self.addCleanup(patcher.stop)


@unittest.skipUnless(POSTGRES_TEST_URL and server.psycopg, 'Set SPLITYM_TEST_POSTGRES_URL and install psycopg')
class PostgresUpiTests(UpiApiTests, unittest.TestCase):
    def configure_database(self):
        schema = f'splitym_test_{uuid.uuid4().hex}'
        admin = server.psycopg.connect(POSTGRES_TEST_URL, autocommit=True)
        self.addCleanup(admin.close)
        admin.execute(f'CREATE SCHEMA {schema}')
        self.addCleanup(admin.execute, f'DROP SCHEMA {schema} CASCADE')
        self.dsn = server.psycopg.conninfo.make_conninfo(POSTGRES_TEST_URL, options=f'-c search_path={schema}')
        patcher = patch.object(server, 'DATABASE_URL', self.dsn)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_import_sqlite_with_and_without_upi(self):
        import migrate_sqlite_to_postgres

        with server.database(write=True) as db:
            db.execute('ALTER TABLE members DROP COLUMN upi_id')
        with tempfile.TemporaryDirectory() as directory:
            for member_id, upi_id in ((100, None), (101, 'sqlite.user@bank')):
                with self.subTest(upi_id=upi_id):
                    source = Path(directory, f'{member_id}.sqlite3')
                    with patch.multiple(server, DB=source, DATABASE_URL=None):
                        server.init_db()
                        with server.database(write=True) as db:
                            if upi_id is None:
                                db.execute('ALTER TABLE members DROP COLUMN upi_id')
                                db.execute('ALTER TABLE members ADD COLUMN reminder_seen TEXT')
                            db.execute('INSERT INTO groups (id, name, code) VALUES (?, ?, ?)',
                                       (member_id, 'Imported group', str(member_id)))
                            db.execute('INSERT INTO members (id, group_id, name, username, colour) VALUES (?, ?, ?, ?, ?)',
                                       (member_id, member_id, 'Imported user', 'imported user', 'blue'))
                            if upi_id is None:
                                db.execute('UPDATE members SET reminder_seen = ? WHERE id = ?', ('2026-12', member_id))
                            else:
                                db.execute('UPDATE members SET upi_id = ? WHERE id = ?', (upi_id, member_id))
                    with patch.dict(os.environ, {'DATABASE_URL': self.dsn, 'ROOMTAB_DB': str(source)}), redirect_stdout(io.StringIO()):
                        migrate_sqlite_to_postgres.main()
                    with server.database() as db:
                        row = db.execute('SELECT upi_id FROM members WHERE id = ?', (member_id,)).fetchone()
                        self.assertEqual(row['upi_id'], upi_id)
