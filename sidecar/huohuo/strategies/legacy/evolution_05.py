# 迁移修改：拆分并适配火火侧车实例存储、配置和时钟（2026-10-28）。
# 原代码及适用许可见 third-party/dsh-trading-core-LICENSE、来源说明.md 和本目录 provenance.json。
"""旧策略确定性算法迁入；来源与改造见 provenance.json。"""
from __future__ import annotations
from .evolution_shared import EvolutionPreviewConflict, EvolutionStrategyNotFound, JsonStore, _CLOSED_LOOP_RUNTIME_KEY, _CURRENT_PREVIEW_KEY, _EVOLUTION_LOCK, _MUTABLE_KINDS, _PREVIEW_COLLECTION, _PREVIEW_TTL_SECONDS, _STRATEGY_ID_PATTERN, _str2md5, datetime, hashlib, json, re, secrets, settings, threading, time

def _apply_action(store: JsonStore, a: dict, *, plugin_registry=None) -> None:
    """把单个 action 落到 strategies 集合（写库）。"""
    from .evolution_01 import _now
    ts = _now()
    if a['type'] in ('promote', 'demote', 'retire'):
        sid = a['sid']

        def apply_transition(current):
            rec = dict(current or {})
            ev = dict(rec.get('evolve') or {})
            if a['type'] == 'promote':
                if a.get('from') == 'watch' and a.get('to') == 'active':
                    if rec.get('status') != 'active' or ev.get('state') != 'watch':
                        raise EvolutionPreviewConflict('策略风险警示已变化，请重新评估')
                else:
                    ev['tier'] = 2
                ev.update({'state': 'active', 'updated_at': ts, 'note': a['reason']})
            elif a['type'] == 'demote':
                ev.update({'state': 'watch', 'updated_at': ts, 'note': a['reason']})
            else:
                ev.update({'state': 'retired', 'updated_at': ts, 'note': a['reason']})
                rec['status'] = 'retired'
                rec['retire_reason'] = a['reason']
            if isinstance(a.get('fitness'), dict):
                ev['fitness'] = a['fitness']
            rec['evolve'] = ev
            return rec
        store.mutate('strategies', sid, apply_transition)
        if a['type'] == 'retire' and bool(getattr(settings, 'evolve_archive_enabled', False)):
            from . import gene_archive as _arch
            _arch.archive_record(store, store.get('strategies', sid) or {}, reason=a.get('reason') or 'retire')
    elif a['type'] == 'mutate':
        generation = 1

        def mark_parent(current):
            nonlocal generation
            parent = dict(current or {})
            generation = int(parent.get('generation') or 0) + 1
            pev = dict(parent.get('evolve') or {})
            pev['mutated_at'] = ts
            parent['evolve'] = pev
            return parent
        store.mutate('strategies', a['parent'], mark_parent)
        try:
            from . import genome
            meta: dict = {}
            if a.get('attribution_note'):
                meta['attribution_note'] = a['attribution_note']
            if a.get('parent') and a.get('parent_b'):
                meta['parent_a'] = a['parent']
                meta['parent_b'] = a['parent_b']
            child_gene = genome.gene_for(a['kind'], a['params'], a['symbols'], a['direction'],
                                         meta=meta or None, asset_pool=a.get('asset_pool'))
        except Exception:
            child_gene = None
        rec = {'id': a['sid'], 'revision': 1, 'name': a['name'], 'kind': a['kind'], 'direction': a['direction'], 'symbols': a['symbols'], 'params': a['params'], 'gene': child_gene, 'status': 'candidate', 'verification_status': 'insufficient', 'source': 'evolution', 'mutated_from': a['parent'], 'generation': generation, 'backtest': {}, 'evolve': {'state': 'active', 'tier': 1, 'updated_at': ts, 'note': f"由 {a['parent']} 变异生成，待回测验证（W→H 回流）"}, 'created_at': ts, 'updated_at': ts}
        parent=store.get('strategies',a['parent']) or {}
        if parent.get('definition_version')==2:
            from ..validation import definition
            from copy import deepcopy
            parents=[parent]
            if a.get('parent_b'):parents.append(store.get('strategies',a['parent_b']) or {})
            bindings=[]
            for p in parents:
                for item in p.get('securities',[]):
                    if item not in bindings:bindings.append(item)
            if not bindings:raise EvolutionPreviewConflict('亲本缺少可信证券身份，不能从代码重建子策略')
            payload={'name':a['name'],'params':a['params'],'direction':a['direction'],
                'rationale':a.get('reason') or '派生候选需重新验证',
                'securities':[{'code':code,'name':'授权亲本证券'} for code in a['symbols']]}
            if isinstance(parent.get('plugin_ref'), dict):
                from .evolution_02 import _enabled_plugin_manifest
                manifest = _enabled_plugin_manifest(store, plugin_registry, parent['plugin_ref'])
                if manifest is None:
                    raise EvolutionPreviewConflict('策略包已停用、卸载或内容指纹变更，不能创建派生候选')
                child=definition(payload,bindings=bindings,plugin_manifest=manifest)
            else:
                child=definition(dict(payload,kind=a['kind']),bindings=bindings)
            rec.update(child,id=a['sid'],source_refs=deepcopy(parent.get('source_refs',[])),
                source_evidence_ids=deepcopy(parent.get('source_evidence_ids',[])),
                lineage=[{'parent_id':p['id'],'parent_revision':p.get('revision'),
                    'rule_semantics_version':p.get('rule_semantics_version','legacy'),
                    'benchmark':deepcopy((p.get('backtest') or {}).get('benchmark')),
                    'securities':deepcopy(p.get('securities',[]))} for p in parents])
            rec['execution_policy']=deepcopy(parent.get('execution_policy') or {k:False for k in ('paper_trade','signal_notifications','evolution_notifications','auto_apply_evolution')})
            rec['gene']['scope']=deepcopy((parent.get('gene') or {}).get('scope',rec['gene'].get('scope',{})))
        else:
            rec['asset_pool']=a.get('asset_pool') or parent.get('asset_pool')
            if a.get('kind')=='composable' and parent.get('rule'):
                rec['rule']=parent['rule']
                if 'entry_signal' in a:
                    if (parent.get('execution_policy') or {}).get('auto_apply_evolution') is not False:
                        raise EvolutionPreviewConflict('结构修改须单独确认')
                    from ..composable import normalize_rule
                    rec['rule'], rec['params'] = normalize_rule(
                        {**parent['rule'], 'signal':a['entry_signal']}, rec['params'])
                if parent.get('universe') is not None:rec['universe']=parent['universe']
                from ..composable import describe
                rec['rule_description']=describe(rec)
        store.set('strategies', a['sid'], rec)

def _lifecycle_entry(record: dict) -> dict:
    return {'strategy_id': record.get('id'), 'name': record.get('name'), 'kind': record.get('kind'), 'tier': int((record.get('evolve') or {}).get('tier') or 1), 'symbols': record.get('symbols'), 'mutated_from': record.get('mutated_from'), 'source': record.get('source')}

def _lifecycle(store: JsonStore, strategy_id: str | None=None) -> dict[str, list[dict]]:
    from .evolution_02 import _strategy_record
    # watch is an evolution flag on an active strategy, counted in evolution_counts only.
    groups = {key: [] for key in ('active', 'candidate', 'retired', 'rejected')}
    for record in (store.all('strategies') or {}).values():
        if not isinstance(record, dict):
            continue
        entry = _lifecycle_entry(record)
        status_value = str(record.get('status') or '')
        evolve_state = str((record.get('evolve') or {}).get('state') or '')
        if status_value == 'active' and evolve_state == 'retired':
            status_value = 'retired'
        if status_value in groups:
            groups[status_value].append(entry)
    if strategy_id is None:
        return groups
    _strategy_record(store, strategy_id)
    all_entries = {str(entry.get('strategy_id')): entry for entries in groups.values() for entry in entries}
    related = {strategy_id}
    changed = True
    while changed:
        changed = False
        for sid, entry in all_entries.items():
            parent = str(entry.get('mutated_from') or '')
            if sid in related and parent and (parent not in related):
                related.add(parent)
                changed = True
            if parent in related and sid not in related:
                related.add(sid)
                changed = True
    return {key: [entry for entry in entries if str(entry.get('strategy_id')) in related] for key, entries in groups.items()}

def record_closed_loop_run(store: JsonStore, *, run_at: str, status_value: str, action_count: int) -> dict:
    """在既有进化审计集合中保存最近一次真实闭环运行，不创建平行状态。"""
    parsed = datetime.fromisoformat(run_at)
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ValueError('run_at 必须是带时区的 ISO-8601 时间')
    if status_value not in {'completed', 'partial', 'failed'}:
        raise ValueError(f'非法闭环运行状态: {status_value}')
    record = {'recent_run_at': parsed.isoformat(timespec='seconds'), 'status': status_value, 'action_count': max(0, int(action_count))}
    store.set(_PREVIEW_COLLECTION, _CLOSED_LOOP_RUNTIME_KEY, record)
    return record

def _evolution_counts(strategies: dict) -> dict[str, int]:
    """把权威 lifecycle/evolve 字段投影为互斥的四类首屏摘要。"""
    from .evolution_03 import evolve
    counts = {'normal': 0, 'watch': 0, 'promote': 0, 'retire': 0}
    for record in strategies.values():
        if not isinstance(record, dict):
            continue
        lifecycle = str(record.get('status') or '')
        evolve = record.get('evolve')
        evolve = evolve if isinstance(evolve, dict) else {}
        evolve_state = str(evolve.get('state') or '')
        try:
            tier = int(evolve.get('tier') or 1)
        except (TypeError, ValueError):
            tier = 1
        if lifecycle == 'retired' or evolve_state == 'retired':
            counts['retire'] += 1
        elif lifecycle == 'active' and evolve_state == 'watch':
            counts['watch'] += 1
        elif lifecycle == 'active' and tier >= 2:
            counts['promote'] += 1
        elif lifecycle == 'active':
            counts['normal'] += 1
    return counts

def status(store: JsonStore | None=None, strategy_id: str | None=None, include_history: bool=True, *, plugin_registry=None) -> dict:
    """闭环状态：数据是否就绪 + 生命周期统计。"""
    from .evolution_01 import _last_applied_at, _now, _validate_strategy_id
    from .evolution_02 import _recent_applied, _scoped_shadow_series, _strategy_record, attribution
    from .evolution_04 import _per_strategy_decisions
    _validate_strategy_id(strategy_id)
    store = store or JsonStore()
    _, n = _scoped_shadow_series(store, strategy_id)
    strats = {strategy_id: _strategy_record(store, strategy_id)} if strategy_id is not None else store.all('strategies') or {}
    lifecycle = _lifecycle(store, strategy_id)
    counts = {key: len(entries) if strategy_id is None else sum((str(entry.get('strategy_id')) == strategy_id for entry in entries)) for key, entries in lifecycle.items()}
    ready = n >= settings.evolve_min_days
    attribution_data = attribution(store, strategy_id)
    per_strategy, _ = _per_strategy_decisions(store, attribution_data, strategy_id, plugin_registry=plugin_registry)
    attributed_days = {row.get('strategy_id'): int(row.get('days_of_data') or 0) for row in attribution_data.get('strategies') or []}
    covered = {p['strategy_id'] for p in per_strategy}
    for s in strats.values():
        if not isinstance(s, dict):
            continue
        if s.get('id') in covered:
            continue
        ev = s.get('evolve') or {}
        valid_days = attributed_days.get(s.get('id'), 0)
        remaining = max(0, settings.evolve_min_days - valid_days)
        if s.get('status') != 'active':
            reason = f"策略当前状态为 {s.get('status') or 'unknown'}，不参与生成衍生"
            behavior = '不参与当前判定'
        elif remaining:
            reason = f'本策略仅 {valid_days} 个有效影子日期，还差 {remaining} 日才进入衍生判定'
            behavior = '等待样本'
        else:
            reason = '当前没有满足条件的衍生候选；需核对影子净值、样本外阈值、变异冷却和策略相关性'
            behavior = '无可衍生动作'
        per_strategy.append({'strategy_id': s.get('id'), 'name': s.get('name'), 'kind': s.get('kind'), 'tier': int(ev.get('tier') or 1), 'symbols': s.get('symbols'), 'nav': None, 'valid_shadow_days': valid_days, 'minimum_shadow_days': settings.evolve_min_days, 'remaining_shadow_days': remaining, 'closed_win_rate_pct': None, 'closed_trades': 0, 'decision': 'none', 'reason': reason, 'behavior': behavior})
    for entry in per_strategy:
        record = strats.get(entry['strategy_id']) or {}
        entry['risk_warning'] = record.get('status') == 'active' and (record.get('evolve') or {}).get('state') == 'watch'
    runtime = store.get(_PREVIEW_COLLECTION, _CLOSED_LOOP_RUNTIME_KEY) or {}
    from .scheduler import next_closed_loop_run_at
    last_applied = _last_applied_at(store, strategy_id)
    return {'as_of': _now(), 'days_of_data': n, 'min_days': settings.evolve_min_days, 'ready': ready, 'counts': counts, 'evolution_counts': _evolution_counts(strats), 'lifecycle': lifecycle, 'note': None if ready else f'影子净值仅 {n} 日，自进化待累积至 {settings.evolve_min_days} 日', 'last_applied_at': last_applied, 'closed_loop_enabled': settings.closed_loop_enabled, 'closed_loop_time': settings.closed_loop_time, 'recent_run_at': runtime.get('recent_run_at'), 'next_scheduled_run_at': next_closed_loop_run_at(), 'per_strategy': per_strategy, 'recent_applied': _recent_applied(store, strategy_id=strategy_id, limit=5) if include_history else []}
