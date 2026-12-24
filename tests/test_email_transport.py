"""邮件传输协议（465 SSL / 587 STARTTLS）与发信前后错误分层契约。"""
import smtplib
import ssl
import unittest
from unittest.mock import patch

from huohuo.contracts import Invalid
from huohuo.notifications.channels import EmailAdapter, build_adapter
from huohuo.notifications.configuration import merge_config
from huohuo.notifications.delivery import DeliveryError


class EmailTransportTests(unittest.TestCase):
    def base_cfg(self, **override):
        return {
            'host': 'smtp.163.com',
            'port': 465,
            'username': 'user@163.com',
            'password': 'synthetic-auth-code',
            'sender': 'user@163.com',
            **override,
        }

    def job(self):
        return {'title': '合成测试', 'content': '仅测试', 'destination': 'user@163.com'}

    def test_merge_config_defaults_and_validates_security(self):
        merged = merge_config('email', {}, self.base_cfg() | {'destination': 'user@163.com'})
        self.assertEqual(merged['security'], 'auto')
        explicit = merge_config('email', merged, {'security': 'ssl'})
        self.assertEqual(explicit['security'], 'ssl')
        with self.assertRaises(Invalid):
            merge_config('email', merged, {'security': 'plaintext'})

    def test_port_465_auto_uses_smtp_ssl_without_starttls(self):
        with patch('huohuo.notifications.channels.smtplib.SMTP_SSL') as smtp_ssl, patch(
            'huohuo.notifications.channels.smtplib.SMTP'
        ) as smtp:
            build_adapter('email', self.base_cfg(port=465)).send(self.job())
            smtp_ssl.assert_called_once()
            smtp.assert_not_called()
            smtp_ssl.return_value.__enter__.return_value.login.assert_called_once_with(
                'user@163.com', 'synthetic-auth-code'
            )
            smtp_ssl.return_value.__enter__.return_value.send_message.assert_called_once()

    def test_port_587_auto_uses_smtp_starttls(self):
        with patch('huohuo.notifications.channels.smtplib.SMTP_SSL') as smtp_ssl, patch(
            'huohuo.notifications.channels.smtplib.SMTP'
        ) as smtp:
            build_adapter('email', self.base_cfg(port=587)).send(self.job())
            smtp.assert_called_once()
            smtp_ssl.assert_not_called()
            client = smtp.return_value.__enter__.return_value
            client.starttls.assert_called_once()
            client.send_message.assert_called_once()

    def test_explicit_security_overrides_port_default(self):
        with patch('huohuo.notifications.channels.smtplib.SMTP_SSL') as smtp_ssl:
            build_adapter('email', self.base_cfg(port=2465, security='ssl')).send(self.job())
            smtp_ssl.assert_called_once()

    def test_pre_send_failures_are_certain_and_send_disconnect_stays_unknown(self):
        with patch('huohuo.notifications.channels.smtplib.SMTP_SSL') as smtp_ssl:
            client = smtp_ssl.return_value.__enter__.return_value
            client.login.side_effect = smtplib.SMTPAuthenticationError(535, b'Auth failed')
            with self.assertRaises(DeliveryError) as ctx:
                EmailAdapter(**self.base_cfg()).send(self.job())
            self.assertEqual(ctx.exception.code, 'smtp_auth_failed')
            self.assertFalse(ctx.exception.outcome_uncertain)
            self.assertFalse(ctx.exception.retryable)

        with patch('huohuo.notifications.channels.smtplib.SMTP_SSL', side_effect=ssl.SSLError('handshake')):
            with self.assertRaises(DeliveryError) as ctx:
                EmailAdapter(**self.base_cfg()).send(self.job())
            self.assertEqual(ctx.exception.code, 'smtp_tls_failed')
            self.assertFalse(ctx.exception.outcome_uncertain)

        with patch('huohuo.notifications.channels.smtplib.SMTP_SSL') as smtp_ssl:
            client = smtp_ssl.return_value.__enter__.return_value
            client.send_message.side_effect = smtplib.SMTPServerDisconnected('dropped after DATA')
            with self.assertRaises(DeliveryError) as ctx:
                EmailAdapter(**self.base_cfg()).send(self.job())
            self.assertEqual(ctx.exception.code, 'smtp_failed')
            self.assertTrue(ctx.exception.outcome_uncertain)

        with patch('huohuo.notifications.channels.smtplib.SMTP_SSL') as smtp_ssl:
            client = smtp_ssl.return_value.__enter__.return_value
            client.send_message.side_effect = smtplib.SMTPSenderRefused(553, b'mismatch', 'user@163.com')
            with self.assertRaises(DeliveryError) as ctx:
                EmailAdapter(**self.base_cfg()).send(self.job())
            self.assertEqual(ctx.exception.code, 'smtp_rejected')
            self.assertFalse(ctx.exception.outcome_uncertain)


if __name__ == '__main__':
    unittest.main()
