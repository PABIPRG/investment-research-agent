"""各服务的最小单目标协议。只取展示字段，绝不把内部任务或配置整体序列化。"""
import base64
import hmac
import time
from urllib.parse import urlencode

from ...contracts import Invalid
from ..delivery import DeliverySuppressed
from .receipts import check_receipt
from .settings import validate_provider
from .transport import post


def _signature(key, message):
    return base64.b64encode(hmac.digest(key.encode(), message.encode(), 'sha256')).decode()


def _bot(channel, config, title, body, link):
    if not title.startswith('火火'):
        title = '火火 · ' + title
    url = config['webhook']
    secret = config.get('secret')
    if channel == 'feishu':
        # 独立的纯文本节点防止研究正文中的标记被解释成群提及。
        lines = [[{'tag': 'text', 'text': body}]]
        if link:
            lines.append([{'tag': 'a', 'href': link, 'text': '回到火火'}])
        payload = {'msg_type': 'post', 'content': {'post': {'zh_cn': {'title': title, 'content': lines}}}}
        if secret:
            timestamp = str(int(time.time()))
            payload.update(timestamp=timestamp, sign=_signature(timestamp + '\n' + secret, ''))
    else:
        text = '\n'.join(filter(None, (title, body, link)))
        payload = {'msgtype': 'text', 'text': {'content': text}}
        if secret:
            timestamp = str(int(time.time() * 1000))
            sign = _signature(secret, timestamp + '\n' + secret)
            url += '&' + urlencode({'timestamp': timestamp, 'sign': sign})
    return post(url, payload)


def _personal(channel, config, title, body, link):
    if channel == 'wxpusher':
        payload = {'spt': config['spt'], 'summary': title, 'content': body, 'contentType': 1}
        if link:
            payload['url'] = link
        return post('https://wxpusher.zjiecode.com/api/send/message/simple-push', payload)
    if channel == 'pushplus':
        return post('https://www.pushplus.plus/send', {
            'token': config['token'], 'title': title, 'template': 'txt', 'channel': 'wechat',
            'content': body + ('\n\n' + link if link else ''),
        })
    if channel == 'pushover':
        payload = {'token': config['app_token'], 'user': config['user_key'], 'title': title, 'message': body}
        if link:
            payload.update(url=link, url_title='打开火火')
        # 普通优先级，不委托服务商循环重发。
        return post('https://api.pushover.net/1/messages.json', payload, form=True)
    chat = config['chat_id']
    return post('https://api.telegram.org/bot' + config['bot_token'] + '/sendMessage', {
        'chat_id': chat if chat.startswith('@') else int(chat),
        'text': '\n'.join(filter(None, (title, body, link))),
        'link_preview_options': {'is_disabled': True},
    })


def _custom(channel, config, title, body, link):
    payload = {'title': title, 'message': body}
    token = config.get('token')
    if channel == 'gotify':
        if link:
            payload['extras'] = {'client::notification': {'click': {'url': link}}}
        url = config['server_url'].rstrip('/') + '/message'
        return post(url, payload, headers={'X-Gotify-Key': token})

    headers = {'Authorization': 'Bearer ' + token} if token else {}
    if channel == 'ntfy':
        if link:
            payload['click'] = link
        payload['topic'] = config['topic']
        url = config.get('server_url', 'https://ntfy.sh').rstrip('/') + '/'
        return post(url, payload, headers=headers)
    if link:
        payload['url'] = link
    return post(config['url'], payload, headers=headers, status_only=True)


class PushAdapter:
    def __init__(self, channel, config):
        self.channel = channel
        self.config = config

    def send(self, job):
        channel, config = self.channel, self.config
        try:
            validate_provider(channel, config)
        except Invalid:
            raise DeliverySuppressed('channel_not_configured', '推送渠道配置无效，请重新核对') from None

        if channel in ('feishu', 'dingtalk'):
            transmit = _bot
        elif channel in ('webhook', 'ntfy', 'gotify'):
            transmit = _custom
        else:
            transmit = _personal
        status, result, delay = transmit(channel, config, job['title'], job['content'], job.get('return_url'))
        check_receipt(channel, config, status, result, delay)
