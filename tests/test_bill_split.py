import base64
import copy
import importlib.util
import io
import json
import threading
import unittest
from contextlib import closing
from datetime import datetime, timedelta, timezone
from http.client import HTTPConnection
from unittest.mock import patch
from urllib.error import HTTPError

import bill_scan
import server
import test_upi
from bill_split import BillError, SUMMARY_FIELDS, review_bill, split_bill
from test_groups import Client


def item(name, amount, quantity=1000, tax=None):
    return {'name': name, 'quantity': quantity, 'amount': amount, 'tax': tax}


def bill(items, payable, mode='added', **summary):
    return {'items': items, 'gst_mode': mode, 'summary': {'payable': payable, **summary}}


def equal(*people):
    return {'mode': 'equal', 'people': {str(person): 1 for person in people}}


def units(**people):
    return {'mode': 'quantity', 'people': people}


def receipt_output(**overrides):
    receipt = {
        'readable': True, 'currency': 'INR', 'merchant': 'Veg Kitchen', 'date': '2026-12-21', 'gst_mode': 'added',
        'items': [{'name': 'Naan', 'quantity': 2000, 'unit_price': 4000, 'listed_amount': 8000,
                   'base_amount': 8000, 'tax': None, 'final_amount': None},
                  {'name': 'Dal', 'quantity': None, 'unit_price': None, 'listed_amount': 12000,
                   'base_amount': 12000, 'tax': None, 'final_amount': None}],
        'summary': {**dict.fromkeys(SUMMARY_FIELDS), 'subtotal': 20000, 'cgst': 500, 'sgst': 500, 'payable': 21000},
        **overrides,
    }
    text = json.dumps(receipt)
    midpoint = len(text) // 2
    return {'status': 'completed', 'steps': [
        {'type': 'thought', 'summary': [{'type': 'text', 'text': 'Ignored thought summary'}]},
        {'type': 'model_output', 'content': [
            {'type': 'text', 'text': text[:midpoint]}, {'type': 'text', 'text': text[midpoint:]},
        ]},
    ]}


class BillMathTests(unittest.TestCase):
    def setUp(self):
        self.members = {'1': 1, '2': 2, '3': 3}

    def test_bill_level_gst_discount_and_separate_charges_follow_item_value(self):
        review = review_bill(bill([
            item('Paneer', 40_000, 2000), item('Naan', 20_000), item('Coffee', 40_000),
        ], 116_000, subtotal=100_000, cgst=9000, sgst=9000, service_charge=4000,
            packaging_charge=1000, delivery_charge=1000, discount=8000))
        self.assertEqual([row['gst'] for row in review['items']], [7200, 3600, 7200])
        self.assertEqual([row['charges'] for row in review['items']], [2400, 1200, 2400])
        self.assertEqual([row['discount'] for row in review['items']], [3200, 1600, 3200])
        shares = split_bill(review, [units(**{'1': 1000, '2': 1000}), equal(1, 2, 3), equal(3)], self.members)
        self.assertEqual([shares['members'][person]['total'] for person in self.members], [30934, 30933, 54133])

    def test_explicit_item_gst_and_bill_gst_do_not_double_count(self):
        review = review_bill(bill([item('Tea', 1000, tax=50), item('Toast', 3000)], 4200, cgst=100, sgst=100))
        self.assertEqual([(row['gst'], row['total']) for row in review['items']], [(50, 1050), (150, 3150)])
        included = review_bill(bill([item('Tea', 1050, tax=50), item('Toast', 3150)], 4200,
                                    mode='included', igst=200))
        self.assertEqual([(row['base'], row['gst'], row['total']) for row in included['items']],
                         [(1000, 50, 1050), (3000, 150, 3150)])
        item_only = review_bill(bill([item('Tea', 1000, tax=50)], 1050))
        self.assertEqual(item_only['items'][0]['gst'], 50)

    def test_equal_rounding_uses_total_then_preserves_component_sums(self):
        review = review_bill(bill([item('Split', 1, tax=1)], 2))
        shares = split_bill(review, [equal(2, 1)], self.members)['members']
        self.assertEqual([shares[person]['total'] for person in ('1', '2')], [1, 1])
        fractional = review_bill(bill([item('Produce', 101, 500)], 100, rounding=-1))
        shares = split_bill(fractional, [units(**{'1': 125, '2': 375})], self.members)['members']
        self.assertEqual([shares[person]['total'] for person in ('1', '2')], [25, 75])
        self.assertEqual(sum(share['rounding'] for share in shares.values()), -1)
        penny = review_bill(bill([item('One paise', 1)], 1))
        shares = split_bill(penny, [equal(3, 2, 1)], self.members)['members']
        self.assertEqual([shares[person]['total'] for person in self.members], [1, 0, 0])

    def test_discount_respects_line_and_member_capacity(self):
        review = review_bill(bill([item('Discounted', 1), item('Gift', 0, tax=4)], 2, discount=3))
        shares = split_bill(review, [equal(1), equal(2, 3)], self.members)['members']
        self.assertEqual([shares[person]['total'] for person in self.members], [0, 1, 1])
        self.assertEqual(sum(share['discount'] for share in shares.values()), 3)

    def test_invalid_reconciliation_and_assignments_are_rejected(self):
        for invalid in (
            bill([item('Tea', 1000)], 1001),
            bill([item('Tea', 1000)], 1000, subtotal=900),
            bill([item('Tea', 1000, -1000)], 1000),
            bill([item('Tea', 1000, tax=1100)], 1000, mode='included'),
            bill([item('Tea', 1000, tax=100)], 1100, cgst=0),
            bill([item('Tea', True)], 1),
            bill([item('Tea', 1000)], 0, discount=1100),
        ):
            with self.subTest(invalid=invalid), self.assertRaises(BillError):
                review_bill(invalid)
        review = review_bill(bill([item('Tea', 1000)], 1000))
        for allocations in ([equal()], [equal(8)], [units(**{'1': 999})], [units(**{'1': 1001})],
                            [{'mode': 'equal', 'people': {'1': True}}], [{}, equal(1)]):
            with self.subTest(allocations=allocations), self.assertRaises(BillError):
                split_bill(review, allocations, self.members)


class BillRecognitionTests(unittest.TestCase):
    def test_provider_request_and_strict_structured_output(self):
        with patch.dict(bill_scan.os.environ, {'SPLITYM_BILL_MODEL': ''}), patch.object(
                bill_scan, 'urlopen', return_value=io.BytesIO(json.dumps(receipt_output()).encode())) as request:
            receipt = bill_scan.scan(b'example-image', 'test-token')
        sent = request.call_args.args[0]
        payload = json.loads(sent.data)
        self.assertEqual(sent.full_url, 'https://generativelanguage.googleapis.com/v1/interactions')
        self.assertEqual(sent.get_header('X-goog-api-key'), 'test-token')
        self.assertNotIn('X-goog-api-key', sent.headers)
        self.assertEqual(payload['model'], 'gemini-3.5-flash-lite')
        self.assertFalse(payload['store'])
        self.assertEqual(payload['response_format']['mime_type'], 'application/json')
        self.assertEqual(payload['response_format']['schema'], bill_scan.RECEIPT_SCHEMA)
        self.assertEqual(payload['input'][1]['mime_type'], 'image/jpeg')
        self.assertEqual(base64.b64decode(payload['input'][1]['data']), b'example-image')
        self.assertEqual([row['name'] for row in receipt['items']], ['Naan', 'Dal'])
        self.assertEqual(receipt['items'][0]['quantity'], 2000)
        self.assertIsNone(receipt['items'][1]['quantity'])

    def test_unreadable_foreign_and_malformed_provider_responses(self):
        for response, expected in (
            (receipt_output(readable=False), 422),
            (receipt_output(currency='other'), 422),
            (receipt_output(currency='USD'), 502),
            (receipt_output(summary={'payable': '21000'}), 502),
            (receipt_output(items=[{'name': 'Tea'}]), 502),
            ({'status': 'incomplete'}, 502),
        ):
            with self.subTest(response=response), self.assertRaises(BillError) as error:
                bill_scan.parsed_receipt(response)
            self.assertEqual(error.exception.status, expected)

    def test_nullable_choices_and_provider_errors(self):
        receipt = bill_scan.parsed_receipt(receipt_output(currency=None, gst_mode=None))
        self.assertIsNone(receipt['currency'])
        self.assertIsNone(receipt['gst_mode'])
        for status, app_status, message in ((403, 502, 'authorize'), (429, 429, 'scan limit')):
            error = HTTPError('https://generativelanguage.googleapis.com/v1/interactions',
                              status, 'Provider error', {}, io.BytesIO(b'Untrusted provider diagnostic'))
            with self.subTest(status=status), patch.object(bill_scan, 'urlopen', side_effect=error):
                with self.assertLogs(level='WARNING'), self.assertRaisesRegex(BillError, message) as raised:
                    bill_scan.scan(b'fixture', 'test-token')
                self.assertEqual(raised.exception.status, app_status)

    def test_quota_reset_uses_pacific_midnight_for_daily_limits(self):
        current = datetime(2026, 3, 8, 10, 30, tzinfo=timezone.utc)
        details = [
            {'@type': 'type.googleapis.com/google.rpc.QuotaFailure',
             'violations': [{'quotaId': 'GenerateRequestsPerDayPerProjectPerModel-FreeTier'}]},
            {'@type': 'type.googleapis.com/google.rpc.RetryInfo', 'retryDelay': '8.25s'},
        ]
        response = HTTPError('https://generativelanguage.googleapis.com/v1/interactions', 429, 'Quota',
                             {'Retry-After': '10'}, io.BytesIO(json.dumps({'error': {'details': details}}).encode()))
        expected = datetime(2026, 3, 9, 7, tzinfo=timezone.utc)
        with closing(response):
            self.assertEqual(bill_scan.quota_retry_at(response, current), expected.timestamp())

    def test_quota_reset_honors_short_retry_hints_and_bad_responses(self):
        current = datetime(2026, 4, 5, 12, tzinfo=timezone.utc)
        detail = {'@type': 'type.googleapis.com/google.rpc.RetryInfo', 'retryDelay': '21.5s'}
        for headers, body, delay in (
            ({'Retry-After': '8'}, json.dumps({'error': {'details': [detail]}}).encode(), 22),
            ({'Retry-After': 'Sun, 05 Apr 2026 12:00:24 GMT'}, b'malformed', 24),
            ({}, b'malformed', 60),
        ):
            with self.subTest(headers=headers, delay=delay):
                response = HTTPError('https://generativelanguage.googleapis.com/v1/interactions', 429, 'Quota',
                                     headers, io.BytesIO(body))
                with closing(response):
                    self.assertEqual(bill_scan.quota_retry_at(response, current), current.timestamp() + delay)

    @unittest.skipUnless(importlib.util.find_spec('PIL'), 'Install Pillow for image tests')
    def test_image_decode_normalization_metadata_and_format_validation(self):
        from PIL import Image

        photo = Image.new('RGB', (400, 200), 'white')
        exif = photo.getexif()
        exif[274] = 6
        for mime, format_ in bill_scan.IMAGE_FORMATS.items():
            with self.subTest(format_=format_):
                buffer = io.BytesIO()
                photo.save(buffer, format=format_, exif=exif)
                decoded = Image.open(io.BytesIO(bill_scan.prepare_image(buffer.getvalue(), mime)))
                self.assertEqual((decoded.format, decoded.size), ('JPEG', (200, 400)))
                self.assertFalse(decoded.getexif())
                if mime != 'image/png':
                    with self.assertRaises(BillError):
                        bill_scan.prepare_image(buffer.getvalue(), 'image/png')
        with self.assertRaises(BillError):
            bill_scan.prepare_image(b'this is not an image', 'image/jpeg')


class BillApiTests:
    def setUp(self):
        self.configure_database()
        server.init_db()
        self.httpd = server.ThreadingHTTPServer(('127.0.0.1', 0), test_upi.QuietHandler)
        self.addCleanup(self.httpd.server_close)
        worker = threading.Thread(target=self.httpd.serve_forever, kwargs={'poll_interval': 0.01}, daemon=True)
        worker.start()
        self.addCleanup(worker.join, 5)
        self.addCleanup(self.httpd.shutdown)
        self.alice, self.bob, self.eve = (Client(self.httpd.server_port) for _ in range(3))
        self.assertEqual(self.alice.request('create', {'group': 'Hostel', 'name': 'Alice', 'password': 'alice-test-pass'})[0], 200)
        self.state = self.alice.request('state')[1]
        self.assertEqual(self.bob.request('join', {'code': self.state['group']['code'], 'name': 'Bob', 'password': 'bob-test-pass'})[0], 200)
        self.assertEqual(self.eve.request('create', {'group': 'Elsewhere', 'name': 'Eve', 'password': 'eve-test-pass'})[0], 200)
        self.alice_id, self.bob_id, self.eve_id = [client.request('state')[1]['me'] for client in (self.alice, self.bob, self.eve)]
        self.payload = {
            'bill': bill([item('Paneer', 2000, 2000), item('Naan', 1000)], 3150, cgst=75, sgst=75),
            'assignments': [units(**{str(self.alice_id): 1000, str(self.bob_id): 1000}), equal(self.alice_id)],
            'payer': self.bob_id, 'reason': 'Canteen', 'method': 'cash', 'occurred_at': server.now().isoformat(),
            'request_key': 'bill-expense-test-001',
        }

    def post(self, path, payload):
        return self.alice.request(path, payload, active_member=self.alice_id)

    def upload(self, client, content_type='image/jpeg', body=b'test-data', length=None, active=None):
        headers = {'Content-Type': content_type, 'X-Splitym-Member': str(active or self.alice_id),
                   'Cookie': f'{server.COOKIE}={client.token}'}
        if length is not None:
            headers['Content-Length'] = str(length)
        with closing(HTTPConnection('127.0.0.1', self.httpd.server_port, timeout=5)) as connection:
            connection.request('POST', '/api/bills/scan', body, headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read())

    def test_review_preview_save_retry_history_and_settlement(self):
        self.assertEqual(self.post('bills/review', self.payload)[0], 200)
        status, preview = self.post('bills/preview', self.payload)
        self.assertEqual(status, 200)
        self.assertEqual(preview['members'][str(self.alice_id)]['total'], 2100)
        self.assertFalse(self.alice.request('state')[1]['entries'])
        status, saved = self.post('expenses/bill', {**self.payload, 'amount': 1, 'shares': {str(self.bob_id): 1}})
        self.assertEqual(status, 200)
        self.assertEqual(self.post('expenses/bill', {**self.payload, 'payer': self.alice_id}), (200, saved))
        alice, bob = (client.request('state')[1] for client in (self.alice, self.bob))
        entry, = alice['entries']
        self.assertEqual((entry['id'], entry['payer'], entry['status'], entry['amount'], entry['split_mode']),
                         (saved['id'], self.bob_id, 'approved', 3150, 'custom'))
        self.assertEqual(alice['balances'][str(self.bob_id)], -2100)
        self.assertEqual(bob['balances'][str(self.alice_id)], 2100)
        self.assertEqual(self.post('settlements', {
            'amount': 2100, 'method': 'online', 'occurred_at': server.now().isoformat(), 'recipient': self.bob_id,
            'request_key': 'bill-settlement-test-001',
        })[0], 200)
        self.assertEqual(self.bob.request('state')[1]['balances'][str(self.alice_id)], 0)

    def test_payer_assignments_and_group_context_are_revalidated(self):
        self.assertEqual(self.alice.request('expenses/bill', self.payload)[0], 409)
        self.assertEqual(self.post('expenses/bill', {**self.payload, 'payer': self.eve_id})[0], 400)
        outside = {**self.payload, 'assignments': [equal(self.eve_id), equal(self.alice_id)]}
        self.assertEqual(self.post('bills/preview', outside)[0], 409)
        bad = copy.deepcopy(self.payload)
        bad['bill']['summary']['payable'] -= 1
        self.assertEqual(self.post('expenses/bill', bad)[0], 400)
        self.assertEqual(self.post('bills/preview', self.payload)[0], 200)
        self.bob.request('groups/leave', {'group_id': self.state['group']['id']})
        self.assertEqual(self.post('expenses/bill', {**self.payload, 'payer': self.alice_id})[0], 409)
        self.assertFalse(self.alice.request('state')[1]['entries'])

    def test_scan_limits_and_authentication(self):
        self.assertEqual(self.upload(Client(self.httpd.server_port))[0], 401)
        self.assertEqual(self.upload(self.alice, active=self.eve_id)[0], 409)
        self.assertEqual(self.upload(self.alice, content_type='image/gif')[0], 415)
        self.assertEqual(self.upload(self.alice, length=bill_scan.MAX_IMAGE_BYTES + 1)[0], 413)
        with patch.dict(bill_scan.os.environ, {'GEMINI_API_KEY': ''}):
            self.assertEqual(self.upload(self.alice)[0], 503)
        with patch.dict(bill_scan.os.environ, {'GEMINI_API_KEY': 'test-key'}), patch.object(
                bill_scan, 'prepare_image', return_value=b'normalized'), patch.object(
                bill_scan, 'scan', return_value={'items': []}) as scan:
            for _ in range(12):
                self.assertEqual(self.upload(self.alice)[0], 200)
            status, response = self.upload(self.alice)
            self.assertEqual(status, 429)
            self.assertNotIn('bill_scan_retry_at', response)
            self.assertEqual(self.upload(self.bob, active=self.bob_id)[0], 200)
        self.assertEqual(scan.call_count, 13)

    def test_gemini_quota_pauses_scanning_across_groups_and_then_expires(self):
        current = server.now().replace(microsecond=0)
        retry_at = int(current.timestamp()) + 120
        with patch.object(server, 'now', return_value=current) as clock, patch.dict(
                bill_scan.os.environ, {'GEMINI_API_KEY': 'test-key'}), patch.object(
                bill_scan, 'prepare_image', return_value=b'normalized'), patch.object(
                bill_scan, 'scan', side_effect=[bill_scan.ScanQuotaError(retry_at), {'items': []}]) as scan:
            status, response = self.upload(self.alice)
            self.assertEqual(status, 429)
            self.assertEqual(response['bill_scan_retry_at'], retry_at)
            self.assertEqual(self.eve.request('state')[1]['bill_scan_retry_at'], retry_at)
            self.assertEqual(self.upload(self.eve, active=self.eve_id), (429, response))
            with server.database(write=True) as db:
                server.pause_bill_scans(db, retry_at - 100)
            self.assertEqual(self.bob.request('state')[1]['bill_scan_retry_at'], retry_at)
            self.assertEqual(self.post('bills/review', self.payload)[0], 200)
            status, _ = self.post('expenses', {
                'amount': 3150, 'reason': 'Manual during quota pause', 'method': 'cash',
                'occurred_at': current.isoformat(), 'split_mode': 'equal', 'shares': {str(self.alice_id): 0},
                'request_key': 'bill-quota-manual-expense',
            })
            self.assertEqual(status, 200)
            self.assertEqual(scan.call_count, 1)
            clock.return_value = current + timedelta(seconds=120)
            self.assertNotIn('bill_scan_retry_at', self.eve.request('state')[1])
            self.assertEqual(self.upload(self.eve, active=self.eve_id)[0], 200)
            self.assertEqual(scan.call_count, 2)

    @unittest.skipUnless(importlib.util.find_spec('PIL'), 'Install Pillow for image tests')
    def test_upload_decodes_image_and_validates_provider_response(self):
        from PIL import Image

        image = io.BytesIO()
        Image.new('RGB', (320, 500), 'white').save(image, 'PNG')
        with patch.dict(bill_scan.os.environ, {'GEMINI_API_KEY': 'test-key'}), patch.object(
                bill_scan, 'urlopen', return_value=io.BytesIO(json.dumps(receipt_output()).encode())):
            status, receipt = self.upload(self.alice, content_type='image/png', body=image.getvalue())
            self.assertEqual(status, 200)
            self.assertEqual(receipt['summary']['cgst'], 500)
            self.assertEqual(self.upload(self.alice, body=image.getvalue())[0], 415)
        self.assertFalse(self.alice.request('state')[1]['entries'])


class SQLiteBillTests(BillApiTests, unittest.TestCase):
    configure_database = test_upi.SQLiteUpiTests.configure_database


@unittest.skipUnless(test_upi.POSTGRES_TEST_URL and server.psycopg, 'Set SPLITYM_TEST_POSTGRES_URL and install psycopg')
class PostgresBillTests(BillApiTests, unittest.TestCase):
    configure_database = test_upi.PostgresUpiTests.configure_database
