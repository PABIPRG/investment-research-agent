"""从 master 通知适配器精选复用；只使用新版显式配置。"""
import smtplib
import ssl
from email.message import EmailMessage
from typing import Any
from .delivery import DeliveryError, DeliverySuppressed
from .push.bark import BarkAdapter
from .push.providers import PushAdapter
from .push.settings import PROVIDERS
from .push.wecom import WeComPusher
from .push.serverchan import ServerChanPusher

class LegacyPusherAdapter:
    """复用已有 Server 酱与企业微信实现，同时接入新投递状态机。"""

    def __init__(self, pusher: Any):
        self.pusher = pusher

    def send(self, job: dict) -> None:
        if not self.pusher.available():
            raise DeliverySuppressed("channel_not_configured", "通知渠道尚未配置")
        try:
            self.pusher.send(job["title"], job["content"])
        except Exception as exc:  # requests 与渠道业务错误都由队列统一退避
            raise DeliveryError(
                "channel_request_failed",
                retryable=True,
                outcome_uncertain=True,
                message=str(exc),
            ) from exc


class EmailAdapter:
    def __init__(
        self,
        *,
        host: str,
        port: int,
        username: str,
        password: str,
        sender: str,
        security: str = "auto",
    ):
        self.host = host
        self.port = port
        self.username = username
        self.password = password
        self.sender = sender
        self.security = security if security in {"auto", "ssl", "starttls"} else "auto"

    def effective_security(self) -> str:
        if self.security in {"ssl", "starttls"}:
            return self.security
        return "ssl" if self.port == 465 else "starttls"

    def send(self, job: dict) -> None:
        if not self.host or not self.sender or job["destination"] in {"", "configured", "default"}:
            raise DeliverySuppressed("email_not_configured", "邮件通知尚未配置完整")
        message = EmailMessage()
        message["Subject"] = job["title"]
        message["From"] = self.sender
        message["To"] = job["destination"]
        message.set_content(job["content"])
        context = ssl.create_default_context()
        mode = self.effective_security()
        # 连接、加密握手与认证阶段尚未发出邮件，失败结果确定；
        # send_message 阶段网络中断才属于结果未知，严格保留 unknown 不自动重发。
        try:
            client = (
                smtplib.SMTP_SSL(self.host, self.port, timeout=15, context=context)
                if mode == "ssl"
                else smtplib.SMTP(self.host, self.port, timeout=15)
            )
        except ssl.SSLError as exc:
            raise DeliveryError("smtp_tls_failed", retryable=False, outcome_uncertain=False, message=str(exc)) from exc
        except (TimeoutError, smtplib.SMTPServerDisconnected) as exc:
            raise DeliveryError("smtp_connect_timeout", retryable=True, outcome_uncertain=False, message=str(exc)) from exc
        except (OSError, smtplib.SMTPException) as exc:
            raise DeliveryError("smtp_connect_failed", retryable=True, outcome_uncertain=False, message=str(exc)) from exc

        with client as conn:
            try:
                if mode == "starttls":
                    conn.starttls(context=context)
                if self.username:
                    conn.login(self.username, self.password)
            except smtplib.SMTPAuthenticationError as exc:
                raise DeliveryError("smtp_auth_failed", retryable=False, outcome_uncertain=False, message=str(exc)) from exc
            except (ssl.SSLError, smtplib.SMTPNotSupportedError) as exc:
                raise DeliveryError("smtp_tls_failed", retryable=False, outcome_uncertain=False, message=str(exc)) from exc
            except (TimeoutError, smtplib.SMTPServerDisconnected) as exc:
                raise DeliveryError("smtp_connect_timeout", retryable=True, outcome_uncertain=False, message=str(exc)) from exc
            except (OSError, smtplib.SMTPException) as exc:
                raise DeliveryError("smtp_connect_failed", retryable=True, outcome_uncertain=False, message=str(exc)) from exc

            try:
                conn.send_message(message)
            except (smtplib.SMTPSenderRefused, smtplib.SMTPRecipientsRefused) as exc:
                raise DeliveryError("smtp_rejected", retryable=False, outcome_uncertain=False, message=str(exc)) from exc
            except (OSError, smtplib.SMTPException) as exc:
                raise DeliveryError(
                    "smtp_failed",
                    retryable=True,
                    outcome_uncertain=True,
                    message=str(exc),
                ) from exc


def build_adapter(channel, config):
    if channel in PROVIDERS: return PushAdapter(channel, config)
    if channel == 'bark': return BarkAdapter(device_key=config.get('device_key'))
    if channel == 'wecom': return LegacyPusherAdapter(WeComPusher(key=config['key']))
    if channel == 'serverchan': return LegacyPusherAdapter(ServerChanPusher(sendkey=config['sendkey']))
    if channel == 'email':
        return EmailAdapter(
            **{k: config[k] for k in ('host', 'port', 'username', 'password', 'sender')},
            security=config.get('security', 'auto'),
        )
    raise DeliverySuppressed('unsupported_channel', '渠道尚未接入')
