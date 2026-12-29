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
from .attention import Attention, SESSION_EMAIL_WAIT
from .presentation import (decision_message, evolution_preview_message, external_message, product_link,
                           session_email_message, strategy_signal_message)
from ..data_plane.mandate_reads import hide_notification, visible_notification

class Notifications:
    def __init__(self, core, adapters=None):
        self.core=core;self.store=core.store
        self.adapters=adapters or {} # 不读取旧凭据，不装配旧 dispatcher。
        from .webpush import WebPush
        self.webpush=WebPush(self)
        from .testing import NotificationTests
        self.tests=NotificationTests(self)
        self.attention=Attention(self)

    def channel_config(self, principal, channel):
        if channel=='webpush':return self.webpush.config(principal)
        row=self.store.repositories.notifications.channel(principal, channel)
        return json.loads(row[0]) if row else {}

    def channel_revision(self, principal, channel):
        if channel=='webpush':return 1 if self.store.repositories.webpush.initialized() else 0
        row=self.store.repositories.notifications.channel_revision(principal, channel)
        return row[0] if row else 0

    def _source_message(self, row):
        """Rebuild legacy strategy messages while keeping new rows immutable."""
        if row['source_kind'] != 'strategy_signal':
            return {'title': row['title'], 'body': row['body']}
        if row['title'] and row['body']:
            return {'title': row['title'], 'body': row['body']}
        signal = self.store.repositories.signals.with_strategy(row['source_id'], row['principal'])
        if not signal:
            return {'title': row['title'] or '策略买卖信号', 'body': row['body'] or '策略信号记录待核对。'}
        strategy = json.loads(signal['strategy_document'] or '{}')
        return strategy_signal_message({
            **dict(signal),
            'strategy_name': strategy.get('name') or signal['strategy_id'],
        })

    def _public_origin(self):
        public = self.store.repositories.notifications.origin()
        return public[0] if public else None

    def bark_test_link(self):
        return product_link({'huohuo-view': 'notifications'}, self._public_origin())

    def config(self, principal):
        row=self.store.repositories.notifications.config(principal)
        prefs=self.store.get_notification_preferences(principal,self.core.instance)
        external = {c: public_config(c, self.channel_config(principal, c), for_settings=True) for c in FIELDS}
        external['bark']['return_link_available'] = bool(self.bark_test_link())
        external['webpush'] = self.webpush.config(principal)
        return {'revision':row['revision'] if row else 0,'enabled':bool(row['enabled']) if row else False,
                'channels':prefs.channels if prefs else ['app'],'timezone':prefs.timezone if prefs else 'Asia/Shanghai',
                'quiet_hours':prefs.quiet_hours if prefs else None,'external':external,
                'external_status':('所有提醒统一使用这里启用的渠道，保存后对现有和新委托生效，不发送测试消息。'
                                   f'对话中的提问和确认等待 {SESSION_EMAIL_WAIT // 60} 分钟仍未处理时，'
                                   '按对话合并发送一封邮件。委托提醒按原计划发送。')}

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
                self.store.repositories.notifications.save_channel(principal, c, canonical(cfg))
            now=datetime.now(timezone.utc);version=current['revision']+1;db=self.store.repositories
            self.store.save_notification_preferences(NotificationPreferences(principal_id=principal,instance_id=self.core.instance,timezone=body['timezone'],quiet_hours=quiet,channels=body['channels'],updated_at=now))
            db.notifications.save_config(principal, version, int(body['enabled']), now.isoformat())
            db.notifications.audit(
                principal, version,
                canonical({**body,'external':{c:public_config(c,cfg) for c,cfg in configs.items()}}),
                now.isoformat(),
            )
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
        self.store.repositories.notifications.save_prompt(decision.decision_id, mandate.principal_id)
        for channel in cfg['channels']:
            if channel not in CHANNELS:continue
            self.store.repositories.notifications.enqueue(
                decision_id=decision.decision_id,
                principal=mandate.principal_id,
                source_id=decision.decision_id,
                mandate_id=mandate.mandate_id,
                revision=decision.mandate_revision,
                generation=generation,
                channel=channel,
                eligible_at=decision.eligible_at.timestamp() if decision.eligible_at else now,
                expires_at=expires_at.timestamp() if expires_at else now+86400,
                updated_at=now,
                created_at=now,
                config_revision=self.channel_revision(mandate.principal_id,channel),
                priority=priority['score'],
                priority_version=priority['version'],
                priority_detail=detail,
                adaptive_threshold=decision.adaptive_threshold,
                adaptive_version=decision.adaptive_version or "",
                adaptive_detail=adaptive_detail,
                research_decision_id=decision.decision_id,
            )

    def enqueue_strategy(self, signal, *, inputs=()):
        """Queue a confirmed paper fill on the user's currently enabled channels.

        No historical signal is replayed when notifications are later enabled.
        """
        cfg = self.config(signal['principal'])
        now = self.core.repo.clock()
        if not cfg['enabled']:
            return {'state': 'disabled', 'channels': []}
        channels = [channel for channel in cfg['channels'] if channel in CHANNELS]
        gateway = getattr(self.store,"source_gateway",None)
        if gateway:
            permitted = []
            for channel in channels:
                try:
                    gateway.ledger.authorize(signal["principal"],inputs,("notify",),recipient=channel)
                except Invalid:
                    continue
                permitted.append(channel)
            if channels and not permitted:
                return {'state':'disabled', 'channels':[]}
            channels = permitted
        message = strategy_signal_message({
            **signal,
            'strategy_name': signal.get('strategy_name') or signal.get('name') or signal['strategy_id'],
        })
        for channel in channels:
            self.store.repositories.notifications.enqueue_strategy(
                decision_id='signal:' + signal['id'],
                principal=signal['principal'],
                source_id=signal['id'],
                revision=signal['strategy_revision'],
                channel=channel,
                eligible_at=now,
                expires_at=now + 86400,
                updated_at=now,
                config_revision=self.channel_revision(signal['principal'], channel),
                priority_detail=json.dumps({
                    'source': 'strategy_signal',
                    'adaptive': 'bypass',
                    'reason': 'confirmed_paper_fill',
                }, ensure_ascii=False, sort_keys=True),
                created_at=now,
                adaptive_detail=json.dumps({
                    'action': 'bypass',
                    'reason': 'strategy_signal_hard_event',
                }, ensure_ascii=False, sort_keys=True),
                title=message['title'],
                body=message['body'],
            )
        return {'state': 'queued' if channels else 'no_channel', 'channels': channels}

    def enqueue_evolution(self, principal, strategy_id, strategy_name, preview, *, applied=False):
        """Keep evolution state changes inside the product.

        Evolution notices are not pager-style events: they share queue state and
        receipts, but never fan out to external channels or consume adaptive
        soft-message quota.
        """
        with self.store.transaction():
            return self._enqueue_evolution(principal, strategy_id, strategy_name, preview, applied)

    def _enqueue_evolution(self, principal, strategy_id, strategy_name, preview, applied):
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
            self.store.repositories.notifications.enqueue_evolution(
                decision_id='evolution:' + token,
                principal=principal,
                source_kind=source_kind,
                source_id=token,
                channel=channel,
                eligible_at=now,
                expires_at=expires,
                updated_at=now,
                config_revision=self.channel_revision(principal, channel),
                priority_detail=json.dumps({
                    'source': source_kind,
                    'strategy_id': strategy_id,
                    'state': 'applied' if applied else 'pending',
                    'delivery_scope': 'app_only',
                    'soft_quota': 'excluded',
                    'adaptive': 'not_applied' if not applied else 'completed_programmatically',
                }, ensure_ascii=False, sort_keys=True),
                created_at=now,
                adaptive_detail=json.dumps({
                    'action': 'bypass',
                    'reason': 'internal_only_evolution_result',
                }, ensure_ascii=False, sort_keys=True),
                title=message['title'],
                body=message['body'],
            )
        return {'state': 'queued' if channels else 'no_channel', 'channels': channels}

    def list(self, principal, *, decision_ids=None):
        rows = self.store.repositories.notifications.visible(principal, decision_ids)
        items = []
        for row in rows:
            if row['source_kind'] == 'mandate':
                message = decision_message(self.store, row['research_decision_id'])
                decision = self.store.repositories.notifications.reason(row['research_decision_id'])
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
            if not visible_notification(self.store,row):
                hide_notification(items[-1])
            if row['channel']=='webpush':
                items[-1]['device_results']=[dict(item) for item in self.store.repositories.webpush.deliveries(row['decision_id'], principal)]
        return {'items': items[:200]}

    def in_app(self, principal):
        with self.store.read_snapshot():
            return self._in_app(principal)

    def acknowledge_app(self, principal, ident):
        if (not isinstance(ident,str) or
                not any(ident.startswith(prefix) for prefix in ('decision:', 'signal:', 'evolution:'))):
            raise Invalid('提醒标识无效')
        with self.store.transaction():
            db=self.store.repositories
            if ident.startswith('decision:'):
                row = db.notifications.research_delivered(principal, ident[9:])
            else:
                row = db.notifications.delivered(principal, ident)
            if not row:
                raise Invalid('提醒不存在或不属于当前用户')
            db.notifications.acknowledge(principal, ident, self.core.repo.clock())
        return {'ok':True}

    def _in_app(self, principal):
        # Read projection only: delivery eligibility remains owned by reserve/send.
        items=[]
        cfg=self.config(principal)
        now=self.core.repo.clock()
        quiet=cfg['quiet_hours']
        active=cfg['enabled'] and 'app' in cfg['channels'] and not (quiet and quiet_hours_until(quiet,datetime.fromtimestamp(now,timezone.utc),cfg['timezone']))
        rows=self.store.repositories.notifications.app_deliveries(principal) if active else []
        for row in rows:
            if row['channel']!='app' or row['status']!='delivered':continue
            ident='decision:'+row['decision_id']
            if self.store.repositories.notifications.responded(principal, ident):continue
            if not visible_notification(self.store,row):
                continue
            message=decision_message(self.store,row['decision_id'],app_context=(self.core,row,now))
            persistent=bool(self.store.repositories.notifications.prompt(row['decision_id'], principal))
            items.append({'id':ident,'kind':'mandate','persistent':persistent,**message,'mandate_id':row['mandate_id'],'decision_id':row['decision_id'],'created_at':row['updated_at']})
        if active:
            for r in self.attention.list(principal)['items']:
                if not self.attention.live(r):continue
                if r['snooze_until'] and r['snooze_until']>now:continue
                delivered=self.store.repositories.notifications.attention_delivered(
                    r['id'], f'attention:{r["id"]}:{r["round"]}',
                )
                if delivered:
                    items.append({'id':f'attention:{r["id"]}:{r["round"]}','kind':'attention','persistent':True,
                                  'attention_id':r['id'],'title':r['title'],'body':r['body'],
                                  'mandate_id':r['mandate_id'],'execution_id':r['execution_id'],
                                  'session_id':r['session_id'],'interaction_id':r['interaction_id'],
                                  'created_at':r['created_at']})
            for row in self.store.repositories.notifications.app_queue(principal):
                ident = row['decision_id']
                if not visible_notification(self.store,row):
                    continue
                if self.store.repositories.notifications.responded(principal, ident):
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
        for row in self.store.repositories.notifications.test_deliveries(principal):
            if row['channel']=='app' and row['status']=='delivered':
                from .testing import TITLE,CONTENT
                items.append({'id':'test:'+row['test_id'],'kind':'test','title':TITLE,'body':CONTENT,'created_at':row['updated_at']})
        scope=hashlib.sha256((self.core.instance+':'+principal).encode()).hexdigest()[:32]
        return {'scope':scope,'items':sorted(items,key=lambda x:(0 if x['kind']=='attention' else 1,x['created_at'],x['id']))}

    def reserve(self, decision_id, channel='app', *, recheck_permit=None):
        # All notification sources share this transaction, eligibility checks and
        # delivery state machine. Only source-specific validity checks differ.
        with self.store.transaction():
            db=self.store.repositories;now=self.core.repo.clock()
            q=db.notifications.find(decision_id, channel)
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
            mode = None
            if source=='attention':
                self.attention.sync_mandates()
                attention=db.attention.find(q['attention_id'])
                if not attention or not self.attention.live(attention):
                    reason='事项已解决、失效或待交互来源需要重新核对'
                elif attention['snooze_until'] and attention['snooze_until']>now:
                    db.notifications.defer_attention(attention['snooze_until'], decision_id, channel);return None
                message={'title':attention['title'],'body':attention['body']} if attention else None
                target={'huohuo-view':'chat' if attention and attention['session_id'] else 'mandates',
                        'mandate':q['mandate_id'],'execution':attention['execution_id'] if attention else None,
                        'session':attention['session_id'] if attention else None,'attention':q['attention_id']}
            elif source=='mandate':
                mandate=self.store.get_mandate_internal(q['mandate_id'])
                generation=db.mandates.generation(q['mandate_id'])
                if (not mandate or mandate.status!='tracking' or mandate.current_revision!=q['revision']
                        or not generation or generation[0]!=q['generation']):
                    reason='委托状态、版本或取消代次已改变'
                else:
                    policy=parse_contact_policy(self.store.get_revision(mandate.mandate_id,mandate.current_revision).contact_policy)
                    mode = policy.mode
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
                row=db.signals.with_strategy(q['source_id'], q['principal'])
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
                record=db.strategies.evolution_preview(q['principal'], q['source_id'])
                preview=json.loads(record[0]) if record else {}
                meta=json.loads(q['priority_detail'] or '{}')
                strategy_id=meta.get('strategy_id')
                if strategy_id=='pool':
                    strategies=[
                        json.loads(row[0]) for row in db.strategies.definitions(q['principal'])
                    ]
                    enabled=any(
                        item.get('status')=='active'
                        and (item.get('execution_policy') or {}).get('evolution_notifications') is True
                        for item in strategies
                    )
                else:
                    strategy_row=db.strategies.definition(q['principal'], strategy_id) if strategy_id else None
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
            if reason is None:
                from ..data_plane.tasks import notification_allowed
                if not notification_allowed(self.store,q,mode):
                    reason='资料源或发送范围待确认'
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
                db.notifications.cancel(reason, now, decision_id, channel);return None
            session_email = channel == 'email' and attention and attention['source_kind'] == 'session'
            if session_email:
                # Also guard rows queued before the waiting period was introduced.
                due = attention['created_at'] + SESSION_EMAIL_WAIT
                if now < due:
                    db.notifications.defer_attention(due, decision_id, channel)
                    return None
            quiet=cfg['quiet_hours']
            until=quiet_hours_until(quiet,datetime.fromtimestamp(now,timezone.utc),cfg['timezone']) if quiet else None
            if until:
                db.notifications.defer(until.timestamp(), now, decision_id, channel);return None
            permit=recheck_permit or uuid.uuid4().hex
            if session_email:
                # One atomic claim and one transport call. Each member keeps its own
                # queue identity, snooze round and durable delivery history.
                batch = self.attention.session_email_batch(q, attention['session_id'], now)
                if not any(row['decision_id'] == decision_id for row in batch):
                    db.notifications.cancel('待回答事项已变化', now, decision_id, channel)
                    return None
                message = session_email_message(batch)
                for row in batch:
                    db.notifications.reserve(permit, now, row['decision_id'], channel)
            elif recheck_permit is None:
                db.notifications.reserve(permit, now, decision_id, channel)
            else:
                db.notifications.touch(now, decision_id, channel, permit)
            result=dict(q)|{
                'permit_id': permit,
                'attempts': q['attempts']+(0 if recheck_permit else 1),
                'source_kind': source,
                'source_id': q['source_id'],
                'signal_id': q['source_id'] if source == 'strategy_signal' else None,
                'preview_token': q['source_id'] if source == 'evolution_preview' else None,
            }
            if channel!='app':
                result.update(channel_config=self.channel_config(q['principal'],channel),**external_message(message,target,channel,self._public_origin()))
                result['destination']=result['channel_config'].get('destination','configured')
            if channel=='webpush':result['webpush_target']=target
            return result

    def settle(self, permit, status, detail='', *, retry_after=0):
        if status not in {'accepted','delivered','unknown','failed','retry'}:raise Invalid('回执状态无效')
        with self.store.transaction():
            db=self.store.repositories;now=self.core.repo.clock()
            q=db.notifications.by_permit(permit['decision_id'], permit['permit_id'], permit['channel'])
            if not q or q['status'] not in {'in_flight','unknown','accepted'}:return
            rows = [q]
            if q['channel'] == 'email' and q['source_kind'] == 'attention':
                rows = db.notifications.email_permit_rows(q['principal'], q['permit_id'])
            for row in rows:
                if row['status'] not in {'in_flight','unknown','accepted'}: continue
                outcome = 'failed' if status == 'retry' and row['attempts'] >= 3 else status
                delay = max(60 * row['attempts'], retry_after)
                db.notifications.settle(outcome, detail, now+delay, now, row['decision_id'], row['channel'])
                db.notifications.save_receipt(row['decision_id'], row['permit_id'], outcome, detail, now, row['channel'])

    def sync_research_channels(self):
        # 只补仍在等待的有效联系决定；历史终态与 unknown 不因配置变化重放。
        rows=self.store.repositories.notifications.channels_to_sync(self.core.repo.clock())
        for row in rows:
            for decision in self.store.list_contact_decisions_for_job(row['job_id']):
                if decision.decision_id==row['decision_id']:
                    self.enqueue(decision,row['generation'])

    def tick(self):
        with self.store.transaction():
            db=self.store.repositories;now=self.core.repo.clock()
            self.sync_research_channels()
            self.attention.sync_mandates()
            self.attention.enqueue()
            now=self.core.repo.clock()
            db.notifications.mark_unknown(now, now-60)
            self.webpush.recover()
            ids=[(r[0],r[1]) for r in db.notifications.eligible(now)]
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
                    self.settle(permit,'unknown' if exc.outcome_uncertain else 'retry' if exc.retryable else 'failed',
                                exc.code, retry_after=exc.retry_after)
                except Exception:self.settle(permit,'unknown','渠道结果未知，需对账，禁止盲重发')
