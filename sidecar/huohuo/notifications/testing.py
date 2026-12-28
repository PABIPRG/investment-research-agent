"""显式确认的一条测试消息；复用渠道适配器，不制造委托或正式联系决定。"""
import uuid
from ..contracts import Invalid, text
from ..execution import Conflict, Missing, digest
from .configuration import CHANNELS, configured
from .channels import build_adapter
from .delivery import DeliveryError, DeliverySuppressed
from .push.settings import PROVIDERS

TITLE='火火 · 测试提醒'
CONTENT='这是一条测试提醒，用于核对通知渠道。'
SAFE_ERROR_DETAILS={
    'push_connect_failed':'连接服务失败，请检查服务地址和网络后再试',
    'push_tls_failed':'无法验证推送服务的 HTTPS 连接，请检查地址和证书',
    'push_unsafe_target':'服务地址未通过公网 HTTPS 检查，未发送测试',
    'push_rejected':'推送请求被拒绝，请核对接收目标、令牌和权限',
    'push_limited':'推送服务已限流，请稍后再试',
    'bot_rejected':'机器人拒绝了请求，请核对群地址、签名密钥、关键词和 IP 限制',
    'bot_busy':'机器人服务繁忙，请稍后再试',
    'pushover_quota':'Pushover 配额已用尽，请核对应用额度',
    'pushplus_quota':'PushPlus 限制了发送，请在平台核对额度和账号状态',
    'pushplus_identity':'请先在 PushPlus 完成发送账号的实名认证',
    'bark_rejected':'Bark 拒绝了测试请求，请核对服务器地址、设备密钥和访问认证',
    'bark_auth_failed':'Bark 访问认证失败，请核对自建服务的用户名和密码',
    'bark_encryption_failed':'Bark 推送加密失败，未发送。请核对加密方式和密钥',
    'bark_rate_limited':'Bark 请求过于频繁，请稍后再试',
    'bark_connect_timeout':'连接 Bark 超时，请检查网络后再试',
    'smtp_auth_failed':'SMTP 认证失败，请核对用户名与邮箱授权码或密码',
    'smtp_tls_failed':'SMTP 加密握手失败，请核对端口与加密方式（465 通常用 SSL，587 用 STARTTLS）',
    'smtp_connect_timeout':'连接 SMTP 服务器超时或被断开，请核对主机、端口与加密方式',
    'smtp_connect_failed':'无法连接 SMTP 服务器，请核对主机地址与端口',
    'smtp_rejected':'邮件服务器拒收，请核对发件邮箱与收件邮箱（多数邮箱要求发件邮箱与用户名一致）',
}

class NotificationTests:
    def __init__(self,notifications):
        self.owner=notifications;self.store=notifications.store;self.clock=notifications.core.repo.clock
    def recover(self,principal):
        self.store.repositories.channel_tests.recover(self.clock(), principal, self.clock()-60)
    @staticmethod
    def view(row):
        return {k:row[k] for k in ('test_id','request_key','channel','target_summary','status','detail','created_at','updated_at','expires_at')}|{'ignores_quiet_hours':True}
    def row(self,principal,session,test_id):
        text(session,'会话',200);text(test_id,'测试编号',100)
        row=self.store.repositories.channel_tests.owned(test_id, principal, session)
        if not row:raise Missing('测试记录不存在或不属于当前会话')
        return row
    def inspect(self,principal,session,test_id):
        with self.store.transaction():
            self.recover(principal)
            return self.view(self.row(principal,session,test_id))
    def list(self,principal):
        with self.store.transaction():
            self.recover(principal)
            return {'items':[self.view(r) for r in self.store.repositories.channel_tests.history(principal)]}
    def cancel(self,principal,session,test_id):
        with self.store.transaction():
            row=self.row(principal,session,test_id)
            if row['status']=='prepared':
                self.store.repositories.channel_tests.cancel(self.clock(), test_id)
            return self.view(self.row(principal,session,test_id))
    def eligible(self,principal,channel,revision):
        cfg=self.owner.config(principal)
        if cfg['revision']!=revision:raise Conflict('提醒配置已变化，请刷新后重新核对测试目标')
        if not cfg['enabled']:raise Invalid('请先开启提醒总开关，再发送测试提醒')
        if channel not in cfg['channels']:raise Invalid('请先启用所选提醒渠道')
        config=self.owner.channel_config(principal,channel) if channel!='app' else {}
        if channel!='app' and not configured(channel,config):raise Invalid('请先在安全表单补齐渠道配置')
        return config
    @staticmethod
    def target(channel,config):
        if channel=='app':return '当前火火网页内提示，并保存测试记录'
        if channel in PROVIDERS:return PROVIDERS[channel].target
        if channel=='bark':
            target = '自建服务' if config.get('server') == 'custom' else 'api.day.app'
            mode = config.get('encryption')
            delivery = f'{mode.upper()} 加密' if mode else '未启用推送加密'
            return f'已保存的 Bark 设备（{target} · {delivery}）'
        if channel=='email':
            name,domain=config['destination'].rsplit('@',1)
            return name[:1]+'***@'+domain
        return '已保存的'+CHANNELS[channel]+('机器人' if channel=='wecom' else '接收渠道')
    def prepare(self,principal,session,body):
        if not isinstance(body,dict) or set(body)-{'subscription_id'}!={'channel','request_key','expected_revision'}:raise Invalid('测试参数无效')
        if (body['channel']=='webpush') != ('subscription_id' in body):raise Invalid('浏览器测试必须绑定具体设备')
        text(session,'会话',200);text(body['request_key'],'请求标识',200)
        channel=body['channel']
        if not isinstance(channel,str) or channel not in CHANNELS or type(body['expected_revision']) is not int or body['expected_revision']<0:raise Invalid('渠道或配置版本无效')
        fp=digest(body)
        with self.store.transaction():
            db=self.store.repositories
            prior=db.channel_tests.prepared(principal, session, body['request_key'])
            if prior:
                if prior['fingerprint']!=fp:raise Conflict('同一测试请求不能更换渠道或配置版本')
                self.recover(principal)
                return self.view(self.row(principal,session,prior['test_id']))
            config=self.eligible(principal,channel,body['expected_revision'])
            now=self.clock();test_id='NTT_'+uuid.uuid4().hex
            db.channel_tests.create(
                test_id=test_id,
                principal=principal,
                session=session,
                request_key=body['request_key'],
                fingerprint=fp,
                channel=channel,
                config_revision=body['expected_revision'],
                channel_revision=self.owner.channel_revision(principal,channel),
                target_summary=self.target(channel,config),
                status='prepared',
                detail='等待你确认后发送一条测试提醒；本次忽略静默时间',
                created_at=now,
                updated_at=now,
                expires_at=now+300,
            )
            if channel=='webpush':
                label=self.owner.webpush.prepare_test(principal,test_id,body['subscription_id'])
                db.channel_tests.set_target('浏览器设备：'+label, test_id)
            return self.view(self.row(principal,session,test_id))
    def send(self,principal,session,body):
        if not isinstance(body,dict) or set(body)!={'test_id','request_key'}:raise Invalid('测试发送参数无效')
        text(body['request_key'],'请求标识',200)
        with self.store.transaction():
            self.recover(principal);row=self.row(principal,session,body['test_id'])
            if row['request_key']!=body['request_key']:raise Conflict('测试请求身份不匹配')
            if row['status']!='prepared':return self.view(row)
            if self.clock()>=row['expires_at']:raise Conflict('测试确认已过期，请重新核对')
            config=self.eligible(principal,row['channel'],row['config_revision'])
            if self.owner.channel_revision(principal,row['channel'])!=row['channel_revision']:raise Conflict('接收目标已变化，请重新核对')
            if row['channel']=='webpush':self.owner.webpush.test_device(principal,row['test_id'])
            job = {'title': TITLE, 'content': CONTENT, 'destination': config.get('destination', 'configured')}
            if row['channel'] == 'bark':
                job['return_url'] = self.owner.bark_test_link()
            self.store.repositories.channel_tests.start(self.clock(), row['test_id'])
        # 事务提交是发送起点。静默时间仅在此显式测试路径忽略；正式通知门禁不变。
        status,detail='delivered','测试提醒已保存到应用内，阅读状态未知'
        if row['channel']=='webpush':
            try:status,detail=self.owner.webpush.send_test(principal,row)
            except (Invalid,Conflict,Missing):status,detail='failed','设备订阅已变化，未完成测试发送'
            except Exception:status,detail='unknown','测试发送结果未知，禁止自动重发'
        elif row['channel']!='app':
            try:
                adapter=self.owner.adapters.get(row['channel']) or build_adapter(row['channel'],config)
                receipt=adapter.send(job)
                if receipt is not None and receipt[0] not in {'accepted','delivered'}:
                    status,detail='unknown','渠道返回未确认的结果，禁止自动重发'
                else:
                    status,detail='accepted','渠道已受理测试提醒，送达与已读尚未确认'
                    if row['channel'] == 'bark' and config.get('encryption', 'none') != 'none':
                        detail += '。请在 iPhone 上核对解密后的测试文案。'
            except DeliverySuppressed:status,detail='failed','渠道未配置或未获授权，未完成测试发送'
            except DeliveryError as error:
                status='unknown' if error.outcome_uncertain else 'failed'
                detail='测试发送结果未知，禁止自动重发' if status=='unknown' else SAFE_ERROR_DETAILS.get(error.code,'测试发送失败，请核对渠道配置')
            except Exception:status,detail='unknown','测试发送结果未知，禁止自动重发'
        with self.store.transaction():
            self.store.repositories.channel_tests.finish(status, detail, self.clock(), row['test_id'])
            return self.view(self.row(principal,session,row['test_id']))
