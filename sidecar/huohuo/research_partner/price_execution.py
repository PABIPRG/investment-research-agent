"""普通绝对价格规则：沿用委托/attempt/证据/联系，不启动模型。"""
import json
import math
from ..contracts import Invalid
from ..index_quotes import index_for, is_index, point_text
from .contact_rules import index_policy_valid
from .market_sources import collect_market
from .market_freshness import fresh_for_contact


def eligible(revision):
    policy = revision.get('contact_policy', {})
    if is_index(revision.get('scope')):
        return index_policy_valid(revision['scope'], policy)
    if revision.get('scope', {}).get('operation') != 'market_quote' or policy.get('mode', 'condition') not in {'condition', 'periodic_check'}:
        return False
    def price(c, depth=0):
        if not isinstance(c, dict) or depth > 4:
            return False
        if c.get('type') in {'all', 'any'}:
            children = c.get('conditions')
            return isinstance(children, list) and 1 <= len(children) <= 8 and all(price(x, depth+1) for x in children)
        threshold = c.get('threshold')
        return (c.get('type') == 'numeric' and c.get('metric') == 'price'
                and c.get('operator') in {'>', '>=', '<', '<=', '==', '!='}
                and type(threshold) in (int, float) and math.isfinite(threshold)
                and c.get('unit') == 'CNY/share' and c.get('method_version') == 'market_v1')
    return price(policy.get('condition'))


def binding(core, execution_id, principal):
    row = core.store._connect().execute('''SELECT r.scope_json,r.contact_policy_json FROM execution_jobs x
        JOIN mandates m USING(mandate_id) JOIN mandate_revisions r ON r.mandate_id=x.mandate_id
        AND r.revision=x.revision WHERE x.execution_id=? AND m.principal_id=?''', (execution_id, principal)).fetchone()
    if not row:
        return False
    return eligible({'scope': json.loads(row['scope_json']), 'contact_policy': json.loads(row['contact_policy_json'])})


def run(server, attempt, token, loader=None):
    repo, core = server.repo, server.mandates
    # 与finish相同的能力校验及回执幂等；重送不重新抓取报价。
    with repo.connection() as db:
        a, stored = repo._attempt(db, attempt, token)
        if stored['principal'] != server.config['principal']:
            raise PermissionError('wrong owner')
        if a['result_hash']:
            return repo.finish(attempt, token, json.loads(stored['result']))
    job = repo.active(attempt, token)
    if not binding(core, job['execution_id'], server.config['principal']):
        raise Invalid('本次执行不是已确认的纯价格条件委托')
    from .model_admission import admit
    decision = admit(server, attempt, token, 'prepare')
    if decision['reason'] == 'intraday_deferred':
        return {'status': 'queued', 'execution_id': decision['execution_id']}
    if decision['mode'] != 'program':
        raise Invalid(decision['detail'])
    document = core.bound_source(job['execution_id'])
    independent = document is None
    if independent:
        try:
            document = loader(job['scope']) if loader else collect_market(job['scope'], server.market, server.calendar)
        except Exception:
            return repo.finish(attempt, token, {'status': 'failed', 'failure_code': 'source_unavailable', 'error': '价格条件来源失败；未回退到模型研究。'})
    if (not isinstance(document, dict) or document.get('scope') != job['scope']
            or document.get('status') != 'ok'
            or not fresh_for_contact(document, job['scope'], repo.clock(), server.calendar)):
        return repo.finish(attempt, token, {'status': 'failed', 'failure_code': 'source_stale_or_unknown', 'error': '价格条件暂不能核对：所需报价缺失、已过期或来源无法核验；保留未知，不视为未到价。'})
    evidence = repo.save_evidence(attempt, token, document)
    # 保留既有价格执行器，但采集后同样核验暂停、改约及来源替代。
    decision = admit(server, attempt, token, 'prepare')
    if decision['mode'] != 'program':
        raise Invalid(decision['detail'])
    index = index_for(job['scope'])
    if index and independent:
        # 初查有时先于周期采集。共用同一份来源记录，避免换源回退到更早的点位。
        try:
            core.sources.accept(server.config['principal'], document, refresh_pending=True)
        except Invalid:
            return repo.finish(attempt, token, {'status': 'failed', 'failure_code': 'source_stale_or_unknown',
                'error': '指数点位过期或同一时刻报价有冲突，等待下一份有效行情。'})
    repo.runtime_receipt(attempt, token, {'session_id': 'program:price-condition-v1', 'message_id': 'calculation:'+attempt})
    row = document['values']['items'][0]
    if index:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        quoted = datetime.fromisoformat(row['as_of']).astimezone(ZoneInfo('Asia/Shanghai'))
        summary = (f"北京时间 {quoted:%Y-%m-%d %H:%M:%S}，{index.name}（{index.code}）报 {point_text(row['price'])} 点。"
                   "已按本次约定核对点位，送达情况见提醒记录。")
    else:
        reading = f"{row.get('name') or row['code']}（{row['code']}）价格 {row['price']} 元/股"
        summary = f"已按来源报价核对价格条件：{reading}，来源时间 {row['as_of']}。条件比较由程序执行，提醒是否送达请查看联系记录；不下单、不修改持仓。"
    # 条件结果与发送资格仍由receive_results/ContactDecisionService按正式规则计算。
    return repo.finish(attempt, token, {'status': 'succeeded', 'execution_id': job['execution_id'], 'scope': job['scope'],
        'evidence_ids': [evidence['evidence_id']], 'summary': summary})


def historical_snapshot(db, attempt_id, revision, result, decision, bound_document):
    """只从当次已绑定证据、不可变规则版本与程序联系决定生成历史记录。"""
    from .contact_rules import readable_rule

    succeeded = result['status'] == 'succeeded'
    metric = result.get('metrics', {}).get('price', {}) if succeeded else {}
    refs = (metric.get('evidence_refs') or result.get('evidence_ids') or []) if succeeded else []
    documents = []
    for ref in refs:
        row = db.execute('SELECT document FROM evidence WHERE id=? AND attempt_id=?', (ref, attempt_id)).fetchone()
        if row:
            documents.append(json.loads(row[0]))
    # 多份资料无法唯一归属时，仅展示已核对的比较值。
    document = (documents[0] if len(documents) == 1 else
                bound_document if not documents else None) or {}
    raw = document.get('raw', {})
    rows = document.get('values', {}).get('items', [])
    quote = rows[0] if len(rows) == 1 else {}
    index = index_for(revision.scope)
    code = index.code if index else revision.scope['entity_id'].rsplit(':', 1)[-1]
    exchange = {'SSE': 'SH', 'SZSE': 'SZ'}[revision.scope['exchange']]
    state = decision.condition_result
    return {
        'revision': decision.mandate_revision,
        'security': f'{code}.{exchange}',
        'source': quote.get('source') or raw.get('source'),
        'field': 'price',
        'price': metric.get('value'),
        'unit': 'point' if index else metric.get('unit'),
        'source_at': quote.get('as_of'),
        'observed_at': document.get('observed_at'),
        'delayed': quote.get('delayed', raw.get('delayed')),
        'source_stale': raw.get('stale'),
        'compared_at': decision.created_at.isoformat() if state in {'met', 'unmet'} else None,
        'condition': revision.contact_policy['condition'],
        'rule': readable_rule(revision.contact_policy, revision.scope),
        'state': state if state in {'met', 'unmet'} else 'unknown',
        'evidence_ids': refs,
    }
