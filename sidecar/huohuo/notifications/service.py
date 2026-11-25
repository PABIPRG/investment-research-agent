import json
import hashlib
import uuid
from datetime import datetime, timezone
from .configuration import CHANNELS, FIELDS, configured, public_config, merge_config, validate_channels
from .channels import build_adapter
from .delivery import DeliveryError, DeliverySuppressed
from .market_gate import current_for_delivery
from .priority import score_for
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from ..contracts import Invalid, canonical
from ..execution import Conflict
from ..research_partner.models import NotificationPreferences
from ..research_partner.contact_policy import parse_quiet_hours, quiet_hours_until, parse_contact_policy
from .attention import Attention
from .presentation import decision_message, external_message

class Notifications:
    def __init__(self, core, adapters=None):
        self.core=core;self.store=core.store
        core.repo.path.chmod(0o600)
        self.adapters=adapters or {} # 不读取旧凭据，不装配旧 dispatcher。
        from .testing import NotificationTests
        self.tests=NotificationTests(self)
        self.attention=Attention(self)

    def channel_config(self, principal, channel):
        row=self.store._connect().execute('SELECT config FROM notification_channels WHERE principal=? AND channel=?',(principal,channel)).fetchone()
        return json.loads(row[0]) if row else {}

    def channel_revision(self, principal, channel):
        row=self.store._connect().execute('SELECT revision FROM notification_channels WHERE principal=? AND channel=?',(principal,channel)).fetchone()
        return row[0] if row else 0

    def config(self, principal):
        row=self.store._connect().execute('SELECT * FROM notification_config WHERE principal=?',(principal,)).fetchone()
        prefs=self.store.get_notification_preferences(principal,self.core.instance)
        return {'revision':row['revision'] if row else 0,'enabled':bool(row['enabled']) if row else False,
                'channels':prefs.channels if prefs else ['app'],'timezone':prefs.timezone if prefs else 'Asia/Shanghai',
                'quiet_hours':prefs.quiet_hours if prefs else None,'external':{c:public_config(c,self.channel_config(principal,c)) for c in FIELDS},'external_status':'所有提醒统一使用这里启用的渠道；保存后对现有和新委托生效，不发送测试消息'}

    def save(self, principal, body):
        if not isinstance(body,dict) or set(body)-{'external'}!={'expected_revision','enabled','timezone','quiet_hours','channels'}:raise Invalid('配置字段不完整')
        if type(body['enabled']) is not bool or type(body['expected_revision']) is not int:raise Invalid('配置类型错误')
        validate_channels(body['channels'])
        external=body.get('external',{})
        if not isinstance(external,dict) or set(external)-set(FIELDS):raise Invalid('不支持的外部渠道')
        try:ZoneInfo(body['timezone'])
        except (ZoneInfoNotFoundError,TypeError,ValueError):raise Invalid('时区无效')
        try:quiet=parse_quiet_hours(body['quiet_hours']) if body['quiet_hours'] is not None else None
        except ValueError as exc:raise Invalid(str(exc)) from None
        with self.store.transaction():
            current=self.config(principal)
            if current['revision']!=body['expected_revision']:raise Conflict('配置已变化，请刷新后重试')
            configs={c:merge_config(c,self.channel_config(principal,c),external.get(c,{})) for c in FIELDS}
            for c in body['channels']:
                if c!='app' and not configured(c,configs[c]):raise Invalid(f'{CHANNELS[c]}配置不完整，请补齐后启用')
            for c,cfg in configs.items():
                self.store._connect().execute('INSERT INTO notification_channels VALUES(?,?,?,1) ON CONFLICT(principal,channel) DO UPDATE SET config=excluded.config,revision=notification_channels.revision+CASE WHEN notification_channels.config!=excluded.config THEN 1 ELSE 0 END',(principal,c,canonical(cfg)))
            now=datetime.now(timezone.utc);version=current['revision']+1;db=self.store._connect()
            self.store.save_notification_preferences(NotificationPreferences(principal_id=principal,instance_id=self.core.instance,timezone=body['timezone'],quiet_hours=quiet,channels=body['channels'],updated_at=now))
            db.execute('INSERT INTO notification_config VALUES(?,?,?,?) ON CONFLICT(principal) DO UPDATE SET revision=excluded.revision,enabled=excluded.enabled,updated_at=excluded.updated_at',(principal,version,int(body['enabled']),now.isoformat()))
            db.execute('INSERT INTO notification_config_audit(principal,revision,body,created_at) VALUES(?,?,?,?)',(principal,version,canonical({**body,'external':{c:public_config(c,cfg) for c,cfg in configs.items()}}),now.isoformat()))
        return self.config(principal)

    def _adaptive_now(self):
        return datetime.fromtimestamp(self.core.repo.clock(),timezone.utc)

    def adaptive_config(self, principal):
        from . import adaptive
        return {
            'adaptive': adaptive.load_policy(self.store,principal),
            'feedback': adaptive.list_feedback(self.store,principal,limit=50),
            'audit': adaptive.list_audit(self.store,principal,limit=20),
        }

    def save_adaptive(self, principal, body):
        from . import adaptive
        adaptive.save_policy(self.store,principal,body,self._adaptive_now())
        return self.adaptive_config(principal)

    def feedback(self, principal, body):
        from . import adaptive
        result=adaptive.record_feedback(self.store,principal,body,self._adaptive_now())
        result['adaptive']=adaptive.load_policy(self.store,principal)
        return result

    def learn_adaptive(self, principal):
        from . import adaptive
        return adaptive.learn(self.store,principal,self._adaptive_now())

    def enqueue(self, decision, generation):
        if decision.decision!='send' and not (decision.decision=='defer' and decision.reason_code=='quiet_hours'):return
        mandate=self.store.get_mandate_internal(decision.mandate_id)
        revision=self.store.get_revision(decision.mandate_id,decision.mandate_revision)
        policy=parse_contact_policy(revision.contact_policy)
        cfg=self.config(mandate.principal_id)
        now=self.core.repo.clock()
        # 优先级用于队列排序；用户开启自适应后，还会参与软消息放行复核。
        # 同一决定的所有渠道共用一份分数。
        priority=score_for(decision,mandate,revision,policy,self.store,now)
        detail=json.dumps(priority['factors'],ensure_ascii=False,sort_keys=True)
        adaptive_detail=json.dumps(decision.adaptive_detail or {},ensure_ascii=False,sort_keys=True)
        # 做T观察只在有限窗口内有效；队列许可不得晚于窗口结束，避免迟到发送。
        expires_at=decision.expires_at
        marker=revision.basis.get('t_trade') if isinstance(revision.basis,dict) else None
        if isinstance(marker,dict) and marker.get('kind')=='t_watch':
            window=marker.get('window_end')
            if type(window) in (int,float):
                cap=datetime.fromtimestamp(window,timezone.utc)
                expires_at=cap if expires_at is None else min(expires_at,cap)
        self.store._connect().execute('INSERT OR IGNORE INTO notification_app_prompts VALUES(?,?)',(decision.decision_id,mandate.principal_id))
        for channel in cfg['channels']:
            if channel not in CHANNELS:continue
            self.store._connect().execute(
                "INSERT OR IGNORE INTO notification_queue("
                "decision_id,principal,mandate_id,revision,generation,channel,status,"
                "eligible_at,expires_at,updated_at,created_at,config_revision,"
                "priority,priority_version,priority_detail,"
                "adaptive_threshold,adaptive_version,adaptive_detail,research_decision_id"
                ") VALUES(?,?,?,?,?,?,'queued',?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    decision.decision_id,
                    mandate.principal_id,
                    mandate.mandate_id,
                    decision.mandate_revision,
                    generation,
                    channel,
                    decision.eligible_at.timestamp() if decision.eligible_at else now,
                    expires_at.timestamp() if expires_at else now+86400,
                    now,
                    now,
                    self.channel_revision(mandate.principal_id,channel),
                    priority['score'],
                    priority['version'],
                    detail,
                    decision.adaptive_threshold,
                    decision.adaptive_version or "",
                    adaptive_detail,
                    decision.decision_id,
                ),
            )

    def list(self, principal, *, decision_ids=None):
        where = 'principal=?'
        params = [principal]
        if decision_ids is not None:
            where += ' AND q.decision_id IN (' + ','.join('?' for _ in decision_ids) + ')'
            params.extend(decision_ids)
        rows=self.store._connect().execute('SELECT q.*,d.reason_code,d.condition_result,d.detail AS decision_detail,d.evidence_ref FROM notification_queue q JOIN contact_decisions d USING(decision_id) WHERE '+where+' ORDER BY q.priority DESC,q.eligible_at ASC,q.updated_at DESC LIMIT 200',params).fetchall()
        messages={}
        items=[]
        for row in rows:
            ident=row['decision_id']
            if ident not in messages:messages[ident]=decision_message(self.store,ident)
            items.append(dict(row)|{'message_title':messages[ident]['title'],'message_body':messages[ident]['body']})
        return {'items':items}

    def in_app(self, principal):
        with self.store.read_snapshot():
            return self._in_app(principal)

    def acknowledge_app(self, principal, ident):
        if not isinstance(ident,str) or not ident.startswith('decision:'):raise Invalid('提醒标识无效')
        with self.store.transaction():
            db=self.store._connect()
            row=db.execute("SELECT 1 FROM notification_queue WHERE principal=? AND research_decision_id=?",(principal,ident[9:])).fetchone()
            if not row:raise Invalid('提醒不存在或不属于当前用户')
            db.execute('INSERT OR IGNORE INTO notification_app_responses VALUES(?,?,?)',(principal,ident,self.core.repo.clock()))
        return {'ok':True}

    def _in_app(self, principal):
        # Read projection only: delivery eligibility remains owned by reserve/send.
        items=[]
        cfg=self.config(principal)
        now=self.core.repo.clock()
        quiet=cfg['quiet_hours']
        active=cfg['enabled'] and 'app' in cfg['channels'] and not (quiet and quiet_hours_until(quiet,datetime.fromtimestamp(now,timezone.utc),cfg['timezone']))
        rows=self.store._connect().execute("SELECT * FROM notification_queue WHERE principal=? AND channel='app' AND status='delivered' AND research_decision_id IS NOT NULL ORDER BY updated_at",(principal,)).fetchall() if active else []
        for row in rows:
            if row['channel']!='app' or row['status']!='delivered':continue
            ident='decision:'+row['decision_id']
            if self.store._connect().execute('SELECT 1 FROM notification_app_responses WHERE principal=? AND notification_id=?',(principal,ident)).fetchone():continue
            message=decision_message(self.store,row['decision_id'])
            persistent=bool(self.store._connect().execute('SELECT 1 FROM notification_app_prompts WHERE decision_id=? AND principal=?',(row['decision_id'],principal)).fetchone())
            items.append({'id':ident,'kind':'mandate','persistent':persistent,**message,'mandate_id':row['mandate_id'],'decision_id':row['decision_id'],'created_at':row['updated_at']})
        if active:
            for r in self.attention.list(principal)['items']:
                if not self.attention.live(r):continue
                if r['snooze_until'] and r['snooze_until']>now:continue
                delivered=self.store._connect().execute("SELECT 1 FROM notification_queue WHERE attention_id=? AND channel='app' AND status='delivered' AND decision_id=?",(r['id'],f'attention:{r["id"]}:{r["round"]}')).fetchone()
                if delivered:
                    items.append({'id':f'attention:{r["id"]}:{r["round"]}','kind':'attention','persistent':True,'attention_id':r['id'],'title':r['title'],'body':r['body'],'mandate_id':r['mandate_id'],'execution_id':r['execution_id'],'session_id':r['session_id'],'created_at':r['created_at']})
        for row in self.store._connect().execute("SELECT * FROM notification_tests WHERE principal=? AND channel='app' AND status='delivered' ORDER BY created_at DESC LIMIT 20",(principal,)):
            if row['channel']=='app' and row['status']=='delivered':
                from .testing import TITLE,CONTENT
                items.append({'id':'test:'+row['test_id'],'kind':'test','title':TITLE,'body':CONTENT,'created_at':row['updated_at']})
        scope=hashlib.sha256((self.core.instance+':'+principal).encode()).hexdigest()[:32]
        return {'scope':scope,'items':sorted(items,key=lambda x:(0 if x['kind']=='attention' else 1,x['created_at'],x['id']))}

    def reserve(self, decision_id, channel='app'):
        # 与暂停/撤权/配置命令共享 BEGIN IMMEDIATE；commit 是发送起点。
        with self.store.transaction():
            db=self.store._connect();now=self.core.repo.clock()
            q=db.execute('SELECT * FROM notification_queue WHERE decision_id=? AND channel=?',(decision_id,channel)).fetchone()
            if not q or q['status'] not in {'queued','deferred','retry'} or q['eligible_at']>now:return None
            if q['attention_id']:
                self.attention.sync_mandates()
                attention=db.execute('SELECT * FROM notification_attention WHERE id=?',(q['attention_id'],)).fetchone()
            else:attention=None
            m=self.store.get_mandate_internal(q['mandate_id']);cfg=self.config(q['principal'])
            generation=db.execute('SELECT generation FROM mandate_generation WHERE mandate_id=?',(q['mandate_id'],)).fetchone()
            reason=None
            if q['attention_id'] and not self.attention.live(attention):reason='事项已解决、失效或待交互来源需要重新核对'
            elif attention and attention['snooze_until'] and attention['snooze_until']>now:
                db.execute("UPDATE notification_queue SET status='deferred',eligible_at=? WHERE decision_id=? AND channel=?",(attention['snooze_until'],decision_id,channel));return None
            elif not attention and (not m or m.status!='tracking' or m.current_revision!=q['revision'] or not generation or generation[0]!=q['generation']):reason='委托状态、版本或取消代次已改变'
            elif now>=q['expires_at']:reason='联系许可已过期'
            elif not cfg['enabled']:reason='用户已关闭提醒'
            elif q['channel'] not in cfg['channels']:reason='渠道已禁用'
            elif q['channel']!='app' and q['config_revision']!=self.channel_revision(q['principal'],q['channel']):reason='渠道配置已变化，请等待新的联系决定'
            elif q['channel']!='app' and not configured(q['channel'],self.channel_config(q['principal'],q['channel'])):reason='渠道配置已清除'
            if reason is None and not attention:
                policy=parse_contact_policy(self.store.get_revision(m.mandate_id,m.current_revision).contact_policy)
                if reason is None and q['adaptive_version'].endswith(':enforce'):
                    from .adaptive import SOFT_MODES,load_policy
                    adaptive=load_policy(self.store,q['principal'])
                    if (
                        adaptive['mode']=='enforce'
                        and policy.mode in SOFT_MODES
                        and q['adaptive_threshold'] is not None
                        and q['priority']<adaptive['threshold']
                    ):
                        reason=f"自适应阈值已提高到 {adaptive['threshold']}，本条 {q['priority']} 分不再放行"
            if reason is None and not attention and not current_for_delivery(self.core, decision_id):
                reason="市场资料已过时或证据不可核对，取消本次发送"
            if reason is None and not attention and getattr(self.core,'position_risk',None):
                reason=self.core.position_risk.reason(q['mandate_id'],exclude_decision=decision_id)
            if reason:
                db.execute("UPDATE notification_queue SET status='cancelled',detail=?,updated_at=? WHERE decision_id=? AND channel=?",(reason,now,decision_id,channel));return None
            quiet=cfg['quiet_hours']
            until=quiet_hours_until(quiet,datetime.fromtimestamp(now,timezone.utc),cfg['timezone']) if quiet else None
            if until:
                db.execute("UPDATE notification_queue SET status='deferred',eligible_at=?,detail='处于静默时段',updated_at=? WHERE decision_id=? AND channel=?",(until.timestamp(),now,decision_id,channel));return None
            permit=uuid.uuid4().hex
            db.execute("UPDATE notification_queue SET status='in_flight',permit_id=?,attempts=attempts+1,updated_at=? WHERE decision_id=? AND channel=?",(permit,now,decision_id,channel))
            result=dict(q)|{'permit_id':permit,'attempts':q['attempts']+1}
            if channel!='app':
                message={'title':attention['title'],'body':attention['body']} if attention else decision_message(self.store,decision_id)
                target={'huohuo-view':'chat' if attention and attention['session_id'] else 'mandates','mandate':q['mandate_id'],'decision':None if attention else decision_id,'execution':attention['execution_id'] if attention else None,'session':attention['session_id'] if attention else None,'attention':q['attention_id']}
                public=self.store._connect().execute("SELECT value FROM meta WHERE key='notification_public_origin'").fetchone()
                result.update(channel_config=self.channel_config(q['principal'],channel),**external_message(message,target,channel,public[0] if public else None))
                result['destination']=result['channel_config'].get('destination','configured')
            return result

    def settle(self, permit, status, detail=''):
        if status not in {'accepted','delivered','unknown','failed','retry'}:raise Invalid('回执状态无效')
        with self.store.transaction():
            db=self.store._connect();now=self.core.repo.clock()
            q=db.execute('SELECT * FROM notification_queue WHERE decision_id=? AND permit_id=? AND channel=?',(permit['decision_id'],permit['permit_id'],permit['channel'])).fetchone()
            if not q or q['status'] not in {'in_flight','unknown','accepted'}:return
            if status=='retry' and q['attempts']>=3:status='failed'
            db.execute('UPDATE notification_queue SET status=?,detail=?,eligible_at=?,updated_at=? WHERE decision_id=? AND channel=?',(status,detail,now+60*q['attempts'],now,q['decision_id'],q['channel']))
            db.execute('INSERT INTO notification_receipts(decision_id,permit_id,status,detail,created_at,channel) VALUES(?,?,?,?,?,?)',(q['decision_id'],q['permit_id'],status,detail,now,q['channel']))

    def sync_research_channels(self):
        # 只补仍在等待的有效联系决定；历史终态与 unknown 不因配置变化重放。
        rows=self.store._connect().execute("SELECT DISTINCT q.decision_id,q.generation,d.job_id FROM notification_queue q JOIN contact_decisions d ON d.decision_id=q.research_decision_id WHERE q.status IN ('queued','deferred','retry') AND q.expires_at>?",(self.core.repo.clock(),)).fetchall()
        for row in rows:
            for decision in self.store.list_contact_decisions_for_job(row['job_id']):
                if decision.decision_id==row['decision_id']:
                    self.enqueue(decision,row['generation'])

    def tick(self):
        with self.store.transaction():
            db=self.store._connect();now=self.core.repo.clock()
            self.sync_research_channels()
            self.attention.sync_mandates()
            self.attention.enqueue()
            now=self.core.repo.clock()
            db.execute("UPDATE notification_queue SET status='unknown',detail='发送后未取得确定回执，禁止自动重发',updated_at=? WHERE status='in_flight' AND updated_at<?",(now,now-60))
            ids=[(r[0],r[1]) for r in db.execute("SELECT decision_id,channel FROM notification_queue WHERE status IN ('queued','deferred','retry') AND eligible_at<=? ORDER BY priority DESC,eligible_at ASC,decision_id,channel",(now,))]
        for did,channel in ids:
            permit=self.reserve(did,channel)
            if not permit:continue
            if permit['channel']=='app':self.settle(permit,'delivered','已保存到应用内回访；不代表用户已读')
            else:
                adapter=self.adapters.get(permit['channel']) or build_adapter(permit['channel'],permit['channel_config'])
                if adapter is None:self.settle(permit,'failed','渠道未配置');continue
                try:
                    receipt=adapter.send(permit)
                    # 旧适配器成功返回 None 只证明受理，不能冒充送达。
                    status,detail=receipt if receipt is not None else ('accepted','渠道已受理，送达未确认')
                    self.settle(permit,status,detail)
                except DeliverySuppressed:self.settle(permit,'failed','渠道未配置或未获授权')
                except DeliveryError as exc:
                    self.settle(permit,'unknown' if exc.outcome_uncertain else 'retry' if exc.retryable else 'failed',exc.code)
                except Exception:self.settle(permit,'unknown','渠道结果未知，需对账，禁止盲重发')
