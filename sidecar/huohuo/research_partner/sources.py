"""来源版本所有者；资料内容与事件原子保存，不从研究归档发事件。"""
import json
from datetime import datetime, timezone
from ..contracts import canonical, Invalid
from ..execution import digest, Conflict
from ..research_entities.bounded import collect, validate_financial_document
from ..contracts import scope as validate_scope
from ..index_quotes import is_index
from ..market.source_transitions import record_source_transition
from ..research import snapshot
from .source_adapters import validate_quote_document, validate_profile_document
from . import intraday
from .market_freshness import fresh_for_contact
from .models import EventEnvelope
from .router import EventRouter
from .market_sources import MARKET_OPERATIONS, HOOKS, collect_market, content_version, validate_market_document

HOOK = 'financial.summary_changed'
LEGACY_OPERATIONS={'financial_summary','company_profile','quote_snapshot'}
HOOKS={**HOOKS,'company_profile':'company.profile_changed','quote_snapshot':'quote.snapshot_changed'}
DISCOVERY_INTERVAL={'financial_summary':1800,'company_profile':21600, **intraday.INTERVALS}

def trigger(scope, policy=None):
    if policy and policy.get('mode', 'condition') != 'condition': return []
    hook=HOOK if scope['operation']=='financial_summary' else HOOKS.get(scope['operation'])
    return [{'hook_type':hook,'scope_key':digest(scope)}] if hook else []

class Sources:
    def __init__(self, core): self.core=core; self.store=core.store

    def quote_window(self, now):
        return intraday.session_state(now, self.core.service.calendar)

    def accept(self, principal, document, *, refresh_pending=False):
        event = self._accept(principal, document, refresh_pending)
        if event is None:
            # 冲突状态必须独立于调用方的失败回执保存，直到有更新的有效报价。
            raise Invalid('同一时间的指数点位有冲突，等待更新的行情')
        return event

    def _accept(self, principal, document, refresh_pending):
        sc=document.get('scope',{})
        operation=sc.get('operation')
        if operation not in LEGACY_OPERATIONS | MARKET_OPERATIONS or document.get('status')!='ok':
            raise Invalid('仅接受已验证且成功的来源文档')
        sc=validate_scope(sc)
        if operation in MARKET_OPERATIONS:validate_market_document(document,sc)
        elif operation=='company_profile':validate_profile_document(document,sc)
        elif operation=='quote_snapshot':validate_quote_document(document,sc)
        else:validate_financial_document(document,sc)
        raw=document.get('raw')
        if operation=='financial_summary' and (not isinstance(raw,dict) or raw.get('code')!=sc['entity_id'].split(':')[-1]): raise Invalid('来源主体不匹配')
        if document.get('source_hash')!=digest(raw): raise Invalid('来源内容指纹不匹配')
        version=content_version(document) if operation in MARKET_OPERATIONS else digest(document['values']) if operation=='quote_snapshot' else digest(raw)
        key=digest(sc)
        now=datetime.now(timezone.utc)
        with self.store.transaction():
            db=self.store._connect()
            if is_index(sc):
                # 只在同一用户、同一指数范围内比较来源时间。相同点位的下一次
                # 轮询也会推进来源更新时间，同时保留旧事件和证据的原始采集时间。
                stamp = datetime.fromisoformat(document['data_as_of']).astimezone(timezone.utc)
                head = db.execute("""SELECT h.updated_at, json_extract(v.document, '$.values.items[0].price'), c.status
                    FROM source_heads h JOIN source_versions v ON v.event_id=h.event_id
                    LEFT JOIN source_checks c ON c.principal=h.principal AND c.scope_key=h.scope_key
                    WHERE h.principal=? AND h.scope_key=? AND h.source=?""",
                    (principal, key, document['source'])).fetchone()
                if head:
                    latest = datetime.fromisoformat(head[0])
                    if stamp < latest:
                        raise Invalid('指数报价早于最近有效点位')
                    if stamp == latest and (head[2] == 'conflict' or head[1] != document['values']['items'][0]['price']):
                        db.execute("""INSERT INTO source_checks VALUES(?,?,?,'conflict','同一时间的指数点位有冲突，等待新行情')
                            ON CONFLICT(principal,scope_key) DO UPDATE SET status=excluded.status,detail=excluded.detail""",
                            (principal, key, self.core.repo.clock()))
                        return None
                    if head[2] == 'conflict':
                        db.execute("""UPDATE source_checks SET status='ok', detail='已核对更新的指数行情', checked_at=?
                            WHERE principal=? AND scope_key=?""", (self.core.repo.clock(), principal, key))
            eid,changed=record_source_transition(db,principal=principal,scope_key=key,entity_id=sc['entity_id'],source=document['source'],version=version,document=document,observed_at=now.isoformat())
            if is_index(sc):
                db.execute('UPDATE source_heads SET updated_at=? WHERE principal=? AND scope_key=? AND source=?',
                           (stamp.isoformat(), principal, key, document['source']))
            if changed:self.store.record_event(EventEnvelope(event_id=eid,hook_type=HOOKS.get(operation,HOOK),producer='market-source' if operation in MARKET_OPERATIONS else 'financial-source',occurred_at=now,observed_at=now,source_version=version,content_hash=version,subject_ids=[sc['entity_id']],payload={'principal':principal,'scope_key':key,'version_kind':'content_hash','source_version':version}))
            if refresh_pending and operation in intraday.INTERVALS:
                if not changed and db.execute(
                        "SELECT 1 FROM event_inbox WHERE event_id=? AND status='pending'", (eid,)).fetchone():
                    # 上一轮可能在事件落库后、首次路由前退出。先走同一幂等路由，再刷新待用报价。
                    self.core.event_router()._route_one(eid)
                intraday.refresh_waiting(self.core, db, principal, key, eid, document)
        return eid

    def catch_up(self, principal, mid):
        # 与创建/恢复的事务共享写锁，消除新订阅和来源入库之间的竞态。
        mandate=self.store.get_mandate_internal(mid)
        revision=self.store.get_revision(mid,mandate.current_revision)
        db=self.store._connect()
        # 恢复时比较最新可用版本，不把暂停期间的每个快照变成积压研究。
        monitor = intraday.is_monitor(revision.scope, revision.contact_policy)
        now, calendar = self.core.repo.clock(), self.core.service.calendar
        if monitor and self.quote_window(now) != 'open':
            return
        for row in db.execute('SELECT event_id FROM source_heads WHERE principal=? AND scope_key=?',(principal,digest(revision.scope))):
            if monitor:
                saved = db.execute('SELECT document FROM source_versions WHERE event_id=?', (row[0],)).fetchone()
                if not saved or not fresh_for_contact(json.loads(saved[0]), revision.scope, now, calendar):
                    continue
            completed=db.execute("""SELECT 1 FROM research_jobs WHERE mandate_id=? AND mandate_revision=?
                AND trigger_event_id=? AND (status='completed' OR json_extract(checkpoint_json,'$.covered_by') IS NOT NULL)""",
                (mid,mandate.current_revision,row[0])).fetchone()
            if not completed:self.core.event_router()._route_one(row[0])

    def discover(self, loader=None):
        # 仅一个到期来源；先持久占据时间槽，网络调用不占事务。异常可见且有退避。
        now=self.core.repo.clock()
        with self.store.transaction():
            db=self.store._connect()
            candidates=db.execute("SELECT DISTINCT m.mandate_id,m.principal_id,r.scope_json,r.contact_policy_json FROM mandates m JOIN mandate_revisions r ON r.mandate_id=m.mandate_id AND r.revision=m.current_revision WHERE m.status='tracking'").fetchall()
            selected=None
            for row in candidates:
                if self.core.position_risk.reason(row['mandate_id']):continue
                if json.loads(row['contact_policy_json']).get('mode', 'condition') != 'condition': continue
                sc=json.loads(row['scope_json'])
                if sc.get('operation') not in LEGACY_OPERATIONS | MARKET_OPERATIONS:continue
                key=digest(sc);old=db.execute('SELECT checked_at FROM source_checks WHERE principal=? AND scope_key=?',(row['principal_id'],key)).fetchone()
                interval=DISCOVERY_INTERVAL.get(sc['operation'],300)
                if old and now-old[0]<interval:continue
                if sc['operation'] in intraday.INTERVALS and self.quote_window(now) != 'open':
                    continue
                selected=(row['principal_id'],sc,key)
                db.execute("""INSERT INTO source_checks VALUES(?,?,?,'collecting','正在读取来源')
                    ON CONFLICT(principal,scope_key) DO UPDATE SET checked_at=excluded.checked_at,
                    status=CASE WHEN status='conflict' THEN status ELSE excluded.status END,
                    detail=CASE WHEN status='conflict' THEN detail ELSE excluded.detail END""",
                    (row['principal_id'],key,now));break
        if selected is None:return {'checked':False}
        principal,sc,key=selected
        try:
            doc=loader(sc) if loader else collect_market(sc,self.core.market,self.core.service.calendar) if sc['operation'] in MARKET_OPERATIONS else snapshot(sc) if sc['operation']=='quote_snapshot' else collect(sc)
            if doc.get('scope') != sc:
                raise Invalid('来源没有返回本次请求的研究范围')
            if doc.get('status') == 'ok' and sc['operation'] in intraday.INTERVALS:
                received, calendar = self.core.repo.clock(), self.core.service.calendar
                if (self.quote_window(received) != 'open'
                        or not fresh_for_contact(doc, sc, received, calendar)):
                    doc = {'status': 'unavailable', 'reason': 'market_source_stale_or_partial'}
            if doc.get('status') == 'ok':
                self.accept(principal, doc, refresh_pending=True)
            status=doc.get('status','error');detail=doc.get('reason','来源内容版本已保存')
        except Exception:status='error';detail='资料采集或入库失败，稍后重试'
        with self.store.transaction():
            self.store._connect().execute("""UPDATE source_checks SET status=?,detail=?
                WHERE principal=? AND scope_key=? AND status!='conflict' AND checked_at=?""",
                (status,detail,principal,key,now))
        return {'checked':True,'status':status}
