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
from .presentation import decision_message, evolution_preview_message, external_message, strategy_signal_message

class Notifications:
    def __init__(self, core, adapters=None):
        self.core=core;self.store=core.store
        core.repo.path.chmod(0o600)
        self.adapters=adapters or {} # 不读取旧凭据，不装配旧 dispatcher。
        from .webpush import WebPush
        self.webpush=WebPush(self)
        from .testing import NotificationTests
        self.tests=NotificationTests(self)
        self.attention=Attention(self)

    def channel_config(self, principal, channel):
        if channel=='webpush':return self.webpush.config(principal)
        row=self.store._connect().execute('SELECT config FROM notification_channels WHERE principal=? AND channel=?',(principal,channel)).fetchone()
        return json.loads(row[0]) if row else {}

    def channel_revision(self, principal, channel):
        if channel=='webpush':return 1 if self.store._connect().execute('SELECT 1 FROM notification_webpush_keys WHERE id=1').fetchone() else 0
        row=self.store._connect().execute('SELECT revision FROM notification_channels WHERE principal=? AND channel=?',(principal,channel)).fetchone()
        return row[0] if row else 0

    def _source_message(self, row):
        """Rebuild legacy strategy messages while keeping new rows immutable."""
        if row['source_kind'] != 'strategy_signal':
            return {'title': row['title'], 'body': row['body']}
        if row['title'] and row['body']:
            return {'title': row['title'], 'body': row['body']}
        signal = self.store._connect().execute(
            'SELECT s.*,d.document AS strategy_document FROM strategy_signals s '
            "JOIN strategy_documents d ON d.principal=s.principal "
            "AND d.collection='strategies' AND d.id=s.strategy_id "
            'WHERE s.id=? AND s.principal=?',
            (row['source_id'], row['principal']),
        ).fetchone()
        if not signal:
            return {'title': row['title'] or '策略买卖信号', 'body': row['body'] or '策略信号记录待核对。'}
        strategy = json.loads(signal['strategy_document'] or '{}')
        return strategy_signal_message({
            **dict(signal),
            'strategy_name': strategy.get('name') or signal['strategy_id'],
        })

    def config(self, principal):
        row=self.store._connect().execute('SELECT * FROM notification_config WHERE principal=?',(principal,)).fetchone()
        prefs=self.store.get_notification_preferences(principal,self.core.instance)
        return {'revision':row['revision'] if row else 0,'enabled':bool(row['enabled']) if row else False,
                'channels':prefs.channels if prefs else ['app'],'timezone':prefs.timezone if prefs else 'Asia/Shanghai',
                'quiet_hours':prefs.quiet_hours if prefs else None,'external':{**{c:public_config(c,self.channel_config(principal,c)) for c in FIELDS},'webpush':self.webpush.config(principal)},'external_status':'所有提醒统一使用这里启用的渠道；保存后对现有和新委托生效，不发送测试消息'}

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
            # Disabling delivery must remain possible after a channel loses its last device.
            for c in body['channels'] if body['enabled'] else []:
                if c!='app' and not configured(c,self.webpush.config(principal) if c=='webpush' else configs[c]):raise Invalid(f'{CHANNELS[c]}配置不完整，请补齐后启用')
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
                "decision_id,principal,source_kind,source_id,mandate_id,revision,generation,channel,status,"
                "eligible_at,expires_at,updated_at,created_at,config_revision,"
                "priority,priority_version,priority_detail,"
                "adaptive_threshold,adaptive_version,adaptive_detail,research_decision_id"
                ") VALUES(?,?,'mandate',?,?,?,?,?,'queued',?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    decision.decision_id,
                    mandate.principal_id,
                    decision.decision_id,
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

    def enqueue_strategy(self, signal):
        """Queue a confirmed paper fill on the user's currently enabled channels.

        No historical signal is replayed when notifications are later enabled.
        """
        cfg = self.config(signal['principal'])
        now = self.core.repo.clock()
        if not cfg['enabled']:
            return {'state': 'disabled', 'channels': []}
        channels = [channel for channel in cfg['channels'] if channel in CHANNELS]
        message = strategy_signal_message({
            **signal,
            'strategy_name': signal.get('strategy_name') or signal.get('name') or signal['strategy_id'],
        })
        for channel in channels:
            self.store._connect().execute(
                'INSERT OR IGNORE INTO notification_queue('
                'decision_id,principal,source_kind,source_id,mandate_id,revision,generation,'
                'channel,status,eligible_at,expires_at,updated_at,config_revision,priority,'
                'priority_version,priority_detail,created_at,adaptive_version,adaptive_detail,title,body'
                ') VALUES(?,?,\'strategy_signal\',?,\'\',?,0,?,\'queued\',?,?,?,?,95,'
                '\'unified-v1\',?,?,\'v1:bypass\',?,?,?)',
                (
                    'signal:' + signal['id'], signal['principal'], signal['id'],
                    signal['strategy_revision'], channel, now,
                    # A next-bar fill is only actionable around the current session;
                    # stale signals remain in strategy history but are not pushed later.
                    now + 86400, now,
                    self.channel_revision(signal['principal'], channel),
                    json.dumps({
                        'source': 'strategy_signal',
                        'adaptive': 'bypass',
                        'reason': 'confirmed_paper_fill',
                    }, ensure_ascii=False, sort_keys=True),
                    now,
                    json.dumps({
                        'action': 'bypass',
                        'reason': 'strategy_signal_hard_event',
                    }, ensure_ascii=False, sort_keys=True),
                    message['title'], message['body'],
                ),
            )
        return {'state': 'queued' if channels else 'no_channel', 'channels': channels}

    def enqueue_evolution(self, principal, strategy_id, strategy_name, preview, *, applied=False):
        """Keep evolution state changes inside the product.

        Evolution notices are not pager-style events: they share queue state and
        receipts, but never fan out to external channels or consume adaptive
        soft-message quota.
        """
        cfg = self.config(principal)
        now = self.core.repo.clock()
        token = preview.get('preview_token') if isinstance(preview, dict) else None
        actions = preview.get('actions') if isinstance(preview, dict) else None
        if (not cfg['enabled'] or 'app' not in cfg['channels']
                or not isinstance(token, str) or not token
                or not isinstance(actions, list) or not actions):
            return {'state': 'disabled', 'channels': []}
        channels = ['app']
        source_kind = 'evolution_applied' if applied else 'evolution_preview'
        message = evolution_preview_message(strategy_name, preview, applied=applied)
        expires = now + 7 * 86400
        raw_expiry = preview.get('_expires_at_epoch')
        if type(raw_expiry) in (int, float):
            expires = min(expires, float(raw_expiry))
        for channel in channels:
            self.store._connect().execute(
                'INSERT OR IGNORE INTO notification_queue('
                'decision_id,principal,source_kind,source_id,mandate_id,revision,generation,'
                'channel,status,eligible_at,expires_at,updated_at,config_revision,priority,'
                'priority_version,priority_detail,created_at,adaptive_version,adaptive_detail,title,body'
                ') VALUES(?,?,?,?,\'\',0,0,?,\'queued\',?,?,?,?,85,'
                '\'unified-v1\',?,?,\'v1:bypass\',?,?,?)',
                (
                    'evolution:' + token, principal, source_kind, token, channel, now, expires, now,
                    self.channel_revision(principal, channel),
                    json.dumps({
                        'source': source_kind,
                        'strategy_id': strategy_id,
                        'state': 'applied' if applied else 'pending',
                        'delivery_scope': 'app_only',
                        'soft_quota': 'excluded',
                        'adaptive': 'not_applied' if not applied else 'completed_programmatically',
                    }, ensure_ascii=False, sort_keys=True),
                    now,
                    json.dumps({
                        'action': 'bypass',
                        'reason': 'internal_only_evolution_result',
                    }, ensure_ascii=False, sort_keys=True),
                    message['title'], message['body'],
                ),
            )
        return {'state': 'queued' if channels else 'no_channel', 'channels': channels}

    def list(self, principal, *, decision_ids=None):
        where = ("principal=? AND source_kind IN "
                 "('mandate','strategy_signal','evolution_preview','evolution_applied')")
        params = [principal]
        if decision_ids is not None:
            where += " AND source_kind='mandate' AND decision_id IN (" + ','.join('?' for _ in decision_ids) + ')'
            params.extend(decision_ids)
        rows = self.store._connect().execute(
            'SELECT * FROM notification_queue WHERE ' + where +
            ' ORDER BY priority DESC,eligible_at ASC,updated_at DESC LIMIT 200',
            params,
        ).fetchall()
        items = []
        for row in rows:
            if row['source_kind'] == 'mandate':
                message = decision_message(self.store, row['research_decision_id'])
                decision = self.store._connect().execute(
                    'SELECT reason_code,condition_result,detail AS decision_detail FROM contact_decisions WHERE decision_id=?',
                    (row['research_decision_id'],),
                ).fetchone()
                extra = dict(decision) if decision else {
                    'reason_code': '', 'condition_result': None, 'decision_detail': '',
                }
                kind = 'mandate'
            else:
                message = self._source_message(row)
                extra = {
                    'reason_code': row['source_kind'],
                    'condition_result': None,
                    'decision_detail': '',
                }
                kind = row['source_kind']
            items.append({
                **dict(row),
                **extra,
                'kind': kind,
                'signal_id': row['source_id'] if kind == 'strategy_signal' else None,
                'preview_token': row['source_id'] if kind in {
                    'evolution_preview', 'evolution_applied',
                } else None,
                'message_title': message['title'],
                'message_body': message['body'],
            } if kind != 'mandate' else {
                **dict(row),
                **extra,
                'kind': kind,
                'message_title': message['title'],
                'message_body': message['body'],
            })
            if row['channel']=='webpush':
                items[-1]['device_results']=[dict(item) for item in self.store._connect().execute(
                    'SELECT d.id,d.label,r.status,r.detail FROM notification_webpush_deliveries r '
                    'JOIN notification_webpush_devices d ON d.id=r.subscription_id '
                    'WHERE r.decision_id=? AND d.principal=? ORDER BY d.created_at,d.id',
                    (row['decision_id'],principal))]
        return {'items': items[:200]}

    def in_app(self, principal):
        with self.store.read_snapshot():
            return self._in_app(principal)

    def acknowledge_app(self, principal, ident):
        if (not isinstance(ident,str) or
                not any(ident.startswith(prefix) for prefix in ('decision:', 'signal:', 'evolution:'))):
            raise Invalid('提醒标识无效')
        with self.store.transaction():
            db=self.store._connect()
            if ident.startswith('decision:'):
                row = db.execute(
                    "SELECT 1 FROM notification_queue WHERE principal=? AND research_decision_id=?",
                    (principal, ident[9:]),
                ).fetchone()
            else:
                row = db.execute(
                    "SELECT 1 FROM notification_queue WHERE principal=? AND decision_id=? "
                    "AND channel='app' AND status='delivered'",
                    (principal, ident),
                ).fetchone()
            if not row:
                raise Invalid('提醒不存在或不属于当前用户')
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
            for row in self.store._connect().execute(
                "SELECT q.*,s.strategy_id FROM notification_queue q "
                "LEFT JOIN strategy_signals s ON q.source_kind='strategy_signal' AND s.id=q.source_id "
                "WHERE q.principal=? AND q.channel='app' AND q.status='delivered' "
                "AND q.source_kind IN "
                "('strategy_signal','evolution_preview','evolution_applied') "
                "ORDER BY q.priority DESC,q.updated_at DESC,q.source_id LIMIT 100",
                (principal,),
            ):
                ident = row['decision_id']
                if self.store._connect().execute(
                    'SELECT 1 FROM notification_app_responses WHERE principal=? AND notification_id=?',
                    (principal, ident),
                ).fetchone():
                    continue
                items.append({
                    'id': ident,
                    'kind': 'strategy' if row['source_kind'] == 'strategy_signal' else 'evolution',
                    'persistent': True,
                    'title': row['title'],
                    'body': row['body'],
                    'strategy_id': row['strategy_id'] if row['source_kind'] == 'strategy_signal' else None,
                    'signal_id': row['source_id'] if row['source_kind'] == 'strategy_signal' else None,
                    'preview_token': row['source_id'] if row['source_kind'] in {
                        'evolution_preview', 'evolution_applied',
                    } else None,
                    'created_at': row['updated_at'],
                })
        for row in self.store._connect().execute("SELECT * FROM notification_tests WHERE principal=? AND channel='app' AND status='delivered' ORDER BY created_at DESC LIMIT 20",(principal,)):
            if row['channel']=='app' and row['status']=='delivered':
                from .testing import TITLE,CONTENT
                items.append({'id':'test:'+row['test_id'],'kind':'test','title':TITLE,'body':CONTENT,'created_at':row['updated_at']})
        scope=hashlib.sha256((self.core.instance+':'+principal).encode()).hexdigest()[:32]
        return {'scope':scope,'items':sorted(items,key=lambda x:(0 if x['kind']=='attention' else 1,x['created_at'],x['id']))}

    def reserve(self, decision_id, channel='app', *, recheck_permit=None):
        # All notification sources share this transaction, eligibility checks and
        # delivery state machine. Only source-specific validity checks differ.
        with self.store.transaction():
            db=self.store._connect();now=self.core.repo.clock()
            q=db.execute('SELECT * FROM notification_queue WHERE decision_id=? AND channel=?',(decision_id,channel)).fetchone()
            if not q:return None
            if recheck_permit is not None:
                if q['status']!='in_flight' or q['permit_id']!=recheck_permit:return None
            elif q['status'] not in {'queued','deferred','retry'} or q['eligible_at']>now:return None
            cfg=self.config(q['principal'])
            reason=None
            attention=None
            mandate=None
            message=None
            target=None
            source=q['source_kind']
            if source=='attention':
                self.attention.sync_mandates()
                attention=db.execute('SELECT * FROM notification_attention WHERE id=?',(q['attention_id'],)).fetchone()
                if not attention or not self.attention.live(attention):
                    reason='事项已解决、失效或待交互来源需要重新核对'
                elif attention['snooze_until'] and attention['snooze_until']>now:
                    db.execute("UPDATE notification_queue SET status='deferred',eligible_at=? WHERE decision_id=? AND channel=?",(attention['snooze_until'],decision_id,channel));return None
                message={'title':attention['title'],'body':attention['body']} if attention else None
                target={'huohuo-view':'chat' if attention and attention['session_id'] else 'mandates',
                        'mandate':q['mandate_id'],'execution':attention['execution_id'] if attention else None,
                        'session':attention['session_id'] if attention else None,'attention':q['attention_id']}
            elif source=='mandate':
                mandate=self.store.get_mandate_internal(q['mandate_id'])
                generation=db.execute('SELECT generation FROM mandate_generation WHERE mandate_id=?',(q['mandate_id'],)).fetchone()
                if (not mandate or mandate.status!='tracking' or mandate.current_revision!=q['revision']
                        or not generation or generation[0]!=q['generation']):
                    reason='委托状态、版本或取消代次已改变'
                else:
                    policy=parse_contact_policy(self.store.get_revision(mandate.mandate_id,mandate.current_revision).contact_policy)
                    if q['adaptive_version'].endswith(':enforce'):
                        from .adaptive import SOFT_MODES,load_policy
                        adaptive=load_policy(self.store,q['principal'])
                        if (adaptive['mode']=='enforce' and policy.mode in SOFT_MODES
                                and q['adaptive_threshold'] is not None and q['priority']<adaptive['threshold']):
                            reason=f"自适应阈值已提高到 {adaptive['threshold']}，本条 {q['priority']} 分不再放行"
                    if reason is None and not current_for_delivery(self.core, decision_id):
                        reason='市场资料已过时或证据不可核对，取消本次发送'
                    if reason is None and getattr(self.core,'position_risk',None):
                        reason=self.core.position_risk.reason(q['mandate_id'],exclude_decision=decision_id)
                message=decision_message(self.store,decision_id) if reason is None else None
                target={'huohuo-view':'mandates','mandate':q['mandate_id'],'decision':decision_id}
            elif source=='strategy_signal':
                row=db.execute(
                    'SELECT s.*,d.document AS strategy_document FROM strategy_signals s '
                    "JOIN strategy_documents d ON d.principal=s.principal AND d.collection='strategies' "
                    'AND d.id=s.strategy_id WHERE s.id=? AND s.principal=?',
                    (q['source_id'],q['principal']),
                ).fetchone()
                if not row:
                    reason='策略信号记录不存在'
                else:
                    strategy=json.loads(row['strategy_document'] or '{}')
                    policy=strategy.get('execution_policy') or {}
                    if strategy.get('status')!='active' or policy.get('paper_trade') is not True:
                        reason='策略已停止或策略虚拟持仓已关闭'
                    elif policy.get('signal_notifications') is not True:
                        reason='策略买卖通知已关闭'
                    message=self._source_message(q)
                    target={'huohuo-view':'evolution','strategy':row['strategy_id'],'signal':row['id']}
            elif source in {'evolution_preview', 'evolution_applied'}:
                record=db.execute(
                    "SELECT document FROM strategy_documents WHERE principal=? "
                    "AND collection='evolution_previews' AND id=?",
                    (q['principal'],q['source_id']),
                ).fetchone()
                preview=json.loads(record[0]) if record else {}
                meta=json.loads(q['priority_detail'] or '{}')
                strategy_id=meta.get('strategy_id')
                if strategy_id=='pool':
                    strategies=[
                        json.loads(row[0]) for row in db.execute(
                            "SELECT document FROM strategy_documents WHERE principal=? "
                            "AND collection='strategies'",
                            (q['principal'],),
                        )
                    ]
                    enabled=any(
                        item.get('status')=='active'
                        and (item.get('execution_policy') or {}).get('evolution_notifications') is True
                        for item in strategies
                    )
                else:
                    strategy_row=db.execute(
                        "SELECT document FROM strategy_documents WHERE principal=? "
                        "AND collection='strategies' AND id=?",
                        (q['principal'],strategy_id),
                    ).fetchone() if strategy_id else None
                    strategy=json.loads(strategy_row[0]) if strategy_row else {}
                    policy=strategy.get('execution_policy') or {}
                    enabled=(
                        bool(strategy)
                        and policy.get('evolution_notifications') is True
                        and (source=='evolution_applied' or strategy.get('status')=='active')
                    )
                expected_status = 'applied' if source=='evolution_applied' else 'pending'
                if not record or preview.get('preview_status')!=expected_status:
                    reason='进化预案状态已变化或失效'
                elif preview.get('_expires_at_epoch') is not None and now>float(preview['_expires_at_epoch']):
                    reason='进化预案已过期'
                elif not enabled:
                    reason='策略已停止或自进化通知已关闭'
                message=self._source_message(q)
                target={'huohuo-view':'evolution','strategy':strategy_id,'preview':q['source_id']}
            else:
                reason='未知通知来源'
            if reason is None and now>=q['expires_at']:
                reason='通知许可已过期'
            if reason is None and not cfg['enabled']:
                reason='用户已关闭提醒'
            if reason is None and q['channel'] not in cfg['channels']:
                reason='渠道已禁用'
            if (reason is None and q['channel']!='app'
                    and q['config_revision']!=self.channel_revision(q['principal'],q['channel'])):
                reason='渠道配置已变化，请等待新的通知'
            if (reason is None and q['channel']!='app'
                    and not configured(q['channel'],self.channel_config(q['principal'],q['channel']))):
                reason='渠道配置已清除'
            if reason:
                db.execute("UPDATE notification_queue SET status='cancelled',detail=?,updated_at=? WHERE decision_id=? AND channel=?",(reason,now,decision_id,channel));return None
            quiet=cfg['quiet_hours']
            until=quiet_hours_until(quiet,datetime.fromtimestamp(now,timezone.utc),cfg['timezone']) if quiet else None
            if until:
                db.execute("UPDATE notification_queue SET status='deferred',eligible_at=?,detail='处于静默时段',updated_at=? WHERE decision_id=? AND channel=?",(until.timestamp(),now,decision_id,channel));return None
            permit=recheck_permit or uuid.uuid4().hex
            if recheck_permit is None:
                db.execute("UPDATE notification_queue SET status='in_flight',permit_id=?,attempts=attempts+1,updated_at=? WHERE decision_id=? AND channel=?",(permit,now,decision_id,channel))
            else:
                db.execute('UPDATE notification_queue SET updated_at=? WHERE decision_id=? AND channel=? AND permit_id=?',(now,decision_id,channel,permit))
            result=dict(q)|{
                'permit_id': permit,
                'attempts': q['attempts']+(0 if recheck_permit else 1),
                'source_kind': source,
                'source_id': q['source_id'],
                'signal_id': q['source_id'] if source == 'strategy_signal' else None,
                'preview_token': q['source_id'] if source == 'evolution_preview' else None,
            }
            if channel!='app':
                public=self.store._connect().execute("SELECT value FROM meta WHERE key='notification_public_origin'").fetchone()
                result.update(channel_config=self.channel_config(q['principal'],channel),**external_message(message,target,channel,public[0] if public else None))
                result['destination']=result['channel_config'].get('destination','configured')
            if channel=='webpush':result['webpush_target']=target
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
            self.webpush.recover()
            ids=[(r[0],r[1]) for r in db.execute("SELECT decision_id,channel FROM notification_queue WHERE status IN ('queued','deferred','retry') AND eligible_at<=? ORDER BY priority DESC,eligible_at ASC,decision_id,channel",(now,))]
        for did,channel in ids:
            permit=self.reserve(did,channel)
            if not permit:continue
            if permit['channel']=='app':self.settle(permit,'delivered','已保存到应用内回访；不代表用户已读')
            elif permit['channel']=='webpush':
                try:
                    status,detail=self.webpush.deliver(permit)
                    self.settle(permit,status,detail)
                except Exception:self.settle(permit,'unknown','浏览器推送结果未知，禁止自动重发')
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
