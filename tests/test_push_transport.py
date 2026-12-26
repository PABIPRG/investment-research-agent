"""仅使用内存套接字替身，检查标准库 HTTP 编码、地址绑定、超时和保密性。"""
from io import BytesIO
import json
import socket
import ssl
from threading import Event
import unittest
from unittest.mock import Mock, patch

from huohuo.notifications.delivery import DeliveryError
from huohuo.notifications.push import transport

HOST = 'notify.example.org'
URL = 'https://' + HOST + '/hook/secret-path?token=secret-query'
IP = '93.184.216.34'


class PushTransportTests(unittest.TestCase):
    def setUp(self):
        self.dns = self.enterContext(patch('socket.getaddrinfo', return_value=[
            (socket.AF_INET, socket.SOCK_STREAM, 6, '', (IP, 443))]))
        self.tcp = self.enterContext(patch('socket.socket')).return_value
        self.tcp.__enter__.return_value = self.tcp
        self.context = self.enterContext(patch('ssl.create_default_context')).return_value
        self.tls = self.context.wrap_socket.return_value

    def reply(self, data, status=200):
        headers = f'HTTP/1.1 {status} Test\r\nContent-Length: {len(data)}\r\nConnection: close\r\n\r\n'
        self.tls.makefile.return_value = BytesIO(headers.encode() + data)

    def test_wire_uses_pinned_ip_and_tls_name_without_exposing_path_in_logs(self):
        self.reply(b'{"id": 1}')
        with self.assertNoLogs(level='DEBUG'):
            result = transport.post(URL, {'message': '合成正文'}, headers={'Authorization': 'Bearer secret'})
        self.assertEqual(result, (200, {'id': 1}, 0))
        self.dns.assert_called_once()
        self.tcp.connect.assert_called_once_with((IP, 443))
        self.context.wrap_socket.assert_called_once_with(self.tcp, server_hostname=HOST)
        wire = b''.join(call.args[0] for call in self.tls.sendall.call_args_list)
        head, body = wire.split(b'\r\n\r\n')
        self.assertTrue(head.startswith(b'POST /hook/secret-path?token=secret-query HTTP/1.1\r\n'))
        self.assertIn(b'Host: notify.example.org', head)
        self.assertEqual(json.loads(body), {'message': '合成正文'})
        self.assertTrue(self.tls.close.called)

    def test_no_redirect_or_retry_and_size_bound(self):
        self.reply(b'', 307)
        self.assertEqual(transport.post(URL, {}), (307, None, 0))
        self.tcp.connect.assert_called_once()
        self.reply(b'{"id":1}' + b' ' * 65536)
        self.assertEqual(transport.post(URL, {}), (200, None, 0))
        self.assertEqual(self.tcp.connect.call_count, 2)
        self.tls.makefile.return_value = BytesIO(
            b'HTTP/1.1 200 OK\r\n' + (b'X-Padding: ' + b'x' * 1024 + b'\r\n') * 64 + b'\r\n')
        with self.assertRaises(DeliveryError) as error:
            transport.post(URL, {}, status_only=True)
        self.assertTrue(error.exception.outcome_uncertain)

    def test_ambiguous_response_is_never_replayed_or_echoed(self):
        for failure in [TimeoutError(URL), ConnectionError(URL)]:
            self.tls.makefile.side_effect = failure
            with self.assertRaises(DeliveryError) as exc:
                transport.post(URL, {})
            self.assertTrue(exc.exception.outcome_uncertain)
            self.assertFalse(exc.exception.retryable)
            self.assertNotIn('secret', str(exc.exception))
        self.assertEqual(self.tcp.connect.call_count, 2)

    def test_tls_or_connect_failure_is_before_send(self):
        self.tcp.connect.side_effect = TimeoutError(URL)
        with self.assertRaises(DeliveryError) as exc:
            transport.post(URL, {})
        self.assertTrue(exc.exception.retryable)
        self.assertFalse(exc.exception.outcome_uncertain)
        self.tcp.connect.side_effect = None
        self.context.wrap_socket.side_effect = ssl.SSLCertVerificationError(URL)
        with self.assertRaises(DeliveryError) as exc:
            transport.post(URL, {})
        self.assertFalse(exc.exception.retryable)
        self.assertFalse(exc.exception.outcome_uncertain)
        self.tls.sendall.assert_not_called()

    def test_dns_timeout_cannot_continue_to_delivery_in_background(self):
        unblock, finished = Event(), Event()

        def slow(*args, **kwargs):
            unblock.wait(2)
            finished.set()
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, '', (IP, 443))]

        self.dns.side_effect = slow
        try:
            with patch.object(transport, 'DNS_TIMEOUT', .03), self.assertRaises(DeliveryError) as exc:
                transport.post(URL, {})
            self.assertTrue(exc.exception.retryable)
            self.assertFalse(exc.exception.outcome_uncertain)
        finally:
            unblock.set()
        self.assertTrue(finished.wait(1))
        self.tcp.connect.assert_not_called()

    def test_partial_headers_at_deadline_do_not_accept_webhook(self):
        self.reply(b'', 200)
        with patch.object(transport, 'monotonic', side_effect=[0, 0, 0, 0, 30]):
            with self.assertRaises(DeliveryError) as error:
                transport.post(URL, {}, status_only=True)
        self.assertTrue(error.exception.outcome_uncertain)
        self.tcp.connect.assert_called_once()

    def test_early_eof_before_header_terminator_never_accepts_or_schedules_retry(self):
        for raw in (b'HTTP/1.1 200 OK\r\n',
                    b'HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 204 OK\r\nConnection: close\r\n',
                    b'HTTP/1.1 429 Busy\r\nRetry-After: 60\r\n'):
            self.tls.makefile.return_value = BytesIO(raw)
            with self.subTest(raw=raw):
                with self.assertRaises(DeliveryError) as error:
                    transport.post(URL, {}, status_only=True)
                self.assertTrue(error.exception.outcome_uncertain)
                self.assertFalse(error.exception.retryable)
        self.assertEqual(self.tcp.connect.call_count, 3)

    def test_complete_headers_suffice_for_webhook_status_and_retry_hint(self):
        for status, headers, delay in [(204, b'', 0), (429, b'Retry-After: 300\r\n', 300)]:
            self.tls.makefile.return_value = BytesIO(
                b'HTTP/1.1 100 Continue\r\n\r\n' + f'HTTP/1.1 {status} Test\r\n'.encode() + headers + b'\r\n')
            self.assertEqual(transport.post(URL, {}, status_only=True), (status, None, delay))

    def test_retry_hint_accepts_date_or_delta_seconds_without_echoing_bad_headers(self):
        with patch.object(transport, 'time', return_value=1700000000.2):
            self.assertEqual(transport._retry_after('Tue, 14 Nov 2023 22:15:20 GMT'), 120)
            self.assertEqual(transport._retry_after('Tue, 14 Nov 2023 22:13:20 GMT'), 0)
            self.assertEqual(transport._retry_after('180'), 180)
            self.assertEqual(transport._retry_after('invalid' + URL), 0)
