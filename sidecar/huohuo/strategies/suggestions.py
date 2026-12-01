"""模型事件候选和存档召回只生成建议；正式候选必须再次预览确认。"""
import json
from ..contracts import Invalid, canonical, text
from ..execution import Conflict, Missing, digest
from .validation import definition, exact
from .legacy import gene_archive, regime


def add(service, docs, kind, source_id, candidate, evidence, *, bindings=None):
    value = definition(candidate,bindings=bindings)
    if kind == 'archive':
        archived=next((a for a in gene_archive.all_archived(docs) if a.get('sid')==source_id),{})
        value['id'] = 'STR_' + digest([source_id,value['id'],archived.get('archived_at'),evidence[0].get('regime')])[:24]
        value['gene']=(docs.get('strategies',source_id) or {}).get('gene',value['gene'])
        value['mutated_from'] = source_id
        parent=docs.get('strategies',source_id) or {}
        from copy import deepcopy
        value['lineage']=[{'parent_id':source_id,'parent_revision':parent.get('revision'),
            'rule_semantics_version':parent.get('rule_semantics_version','legacy'),
            'benchmark':deepcopy((parent.get('backtest') or {}).get('benchmark')),
            'securities':deepcopy(parent.get('securities',[]))}]
    if docs.get('strategies', value['id']): return None
    fingerprint = digest(value); sid = 'SSG_' + digest([docs.principal, kind, source_id, fingerprint])[:32]
    document = {'candidate': value, 'evidence': evidence}
    service.store._connect().execute('INSERT OR IGNORE INTO strategy_suggestions VALUES(?,?,?,?,?,?,?,?,?)',
        (sid, docs.principal, kind, source_id, fingerprint, canonical(document), 'pending', service.clock(), None))
    return sid


def list_pending(service, principal):
    return [{**dict(row), 'document': json.loads(row['document'])} for row in service.store._connect().execute(
        "SELECT id,source_kind,source_id,document,status,created_at,strategy_id FROM strategy_suggestions WHERE principal=? ORDER BY created_at DESC,id LIMIT 50", (principal,))]


def prepare(service, docs, payload):
    exact(payload, ('suggestion_id',))
    text(payload['suggestion_id'], '候选建议', 100)
    row = service.store._connect().execute('SELECT * FROM strategy_suggestions WHERE id=? AND principal=?', (payload['suggestion_id'], docs.principal)).fetchone()
    if not row: raise Missing('候选建议不存在')
    if row['status'] != 'pending': raise Conflict('候选建议已经处理，请刷新')
    value = json.loads(row['document'])['candidate']
    from .validation import check_identities
    check_identities(value['securities'],allow_saved=True)
    for origin in value.get('lineage',[]):
        if (docs.get('strategies',origin['parent_id']) or {}).get('revision')!=origin['parent_revision']:raise Conflict('归档亲本版本已变化，请重新生成候选')
    if docs.get('strategies', value['id']): raise Conflict('同一策略已保存')
    if len(docs.all('strategies')) >= 100: raise Invalid('当前实例最多保存 100 项策略')
    return row, value


def accept(service, docs, payload, stamp):
    row, value = prepare(service, docs, payload)
    record = {**value, 'revision': 1, 'status': 'candidate', 'verification_status': 'insufficient',
              'backtest': {}, 'source': 'confirmed_' + row['source_kind'], 'created_at': stamp,
              'updated_at': stamp, 'evolve': {'state': 'active', 'tier': 1},
              'source_refs': json.loads(row['document'])['evidence']}
    from .legacy import ledger
    ledger.record_candidate(docs,event={'event_type':row['source_kind'],'date':stamp[:10]},direction=record['direction'],symbol_codes=record['symbols'],date=stamp[:10])
    docs.set('strategies', record['id'], record)
    service.store._connect().execute("UPDATE strategy_suggestions SET status='accepted',strategy_id=? WHERE id=?", (record['id'], row['id']))
    return record


def recall(service, docs, policy):
    from . import market
    from .validation import check_identities
    created=[];skipped=[]
    if not policy.get('enabled') or not policy.get('archive_recall'):
        return {'suggestions':[],'note':'归档召回未获当前计划授权'}
    for archive in gene_archive.all_archived(docs):
        old_id=archive.get('sid');previous=docs.get('strategies',old_id) or {}
        if old_id not in policy['strategy_ids'] or previous.get('status') in ('candidate','active','watch'):continue
        current=market.latest(docs,previous,service.today().isoformat())
        if current.get('date')!=service.today().isoformat() or current.get('regime') in (None,'unknown'):
            skipped.append({'strategy_id':old_id,'status':'unknown','reason':current.get('reason','本期环境未知')});continue
        if old_id not in {a['sid'] for a in gene_archive.revival_candidates(docs,current['regime'],limit=100)}:continue
        bindings=archive.get('securities') or previous.get('securities')
        if not bindings:skipped.append({'strategy_id':old_id,'reason':'归档身份缺失'});continue
        if previous.get('definition_version')==2:
            if any(archive.get(k)!=previous.get(k) for k in ('definition_version','rule_semantics_version','engine_version','data_contract_version','cost_model_version','securities')):
                skipped.append({'strategy_id':old_id,'reason':'归档身份或版本不匹配'});continue
            try:check_identities(bindings,allow_saved=True)
            except (Invalid,Conflict):skipped.append({'strategy_id':old_id,'reason':'身份已变化或不可核验'});continue
        value={'name':'召回·'+str(archive.get('name','策略'))[:90],'kind':archive['kind'],'params':archive['params'],
            'securities':[{'code':s['code'],'name':s['name']} for s in bindings],
            'direction':archive.get('direction','其他'),'rationale':'归档建议确认后重新回测，不沿用旧收益结论'}
        suggestion=add(service,docs,'archive',old_id,value,[{'archive_id':old_id,'regime':current['regime'],
            'date':current['date'],'context':current.get('context')}],bindings=bindings)
        if suggestion:created.append(suggestion)
    return {'suggestions':created,'skipped_subjects':skipped,'note':'归档召回只生成待确认建议；未知环境不召回，保存后重新验证'}
