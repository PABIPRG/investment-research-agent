"""A local backtest is not automatically a chat, export or model input."""
from __future__ import annotations

import json

from ..contracts import Invalid, text
from ..data_plane.evidence import SESSION_ACTIONS
from ..execution import digest
from .storage import Documents


def membership_actions(chat=False, *, save=False):
    # One bounded sector snapshot read, not a multi-symbol batch query. Requiring
    # "batch" made the built-in directory unavailable under personal defaults and
    # kept it unavailable even after the user granted chat use.
    actions = ("query","local","compute")
    if save:
        actions += ("retain","evidence","derived")
    return tuple(dict.fromkeys(actions + (SESSION_ACTIONS if chat else ())))


def membership_inputs(store, principal, preview_id, command, session, chat=False):
    gateway = getattr(store,"source_gateway",None)
    if not gateway or not command.get("universe"):
        return []
    return gateway.ledger.check(principal,"strategy_selection",preview_id,membership_actions(chat,save=True),
                                session=session,result=command["universe"])


def definition_proof(strategy):
    ids = strategy.get("source_evidence_ids",[])
    return [ids,strategy["universe"]] if strategy.get("universe") else ids


def definition_inputs(store, principal, strategy, actions):
    gateway = getattr(store, "source_gateway", None)
    if not gateway or not (strategy and (strategy.get("source_evidence_ids") or strategy.get("universe"))):
        return []
    return gateway.ledger.check(principal, "definition", strategy["id"], actions,
                                result=definition_proof(strategy))


def bind_attempt(ledger, target, execution, attempt, eid, document, sources):
    from ..data_plane.dependencies import inherited
    run = ledger.store.repositories.strategies.execution_result(target.principal, execution, target.id)
    if not run or not run["result"]:
        raise Invalid("缺少本次策略运行的依据")
    principal, key, action = target.principal, run["id"], run["action"]
    ledger.check(principal,action,key,target.actions,session=key,result=json.loads(run["result"]))
    uses = inherited(ledger,principal,action,key,key)
    actual = [s for s,_,_,formula in uses if formula!="strategy.selection"]
    if {digest(s) for s in sources}!={digest(s) for s in actual}:
        raise Invalid("策略运行与本次取数依据不符")
    ledger.bind_inputs(principal,attempt,"attempt",eid,uses,document)


def session_inputs(store, principal):
    gateway = getattr(store, "source_gateway", None)
    if not gateway:
        return []
    docs = Documents(store, principal)
    if store.repositories.strategies.exists(principal):
        raise Invalid("模拟记录缺少可用于对话的来源依据")
    inputs = []
    for strategy in docs.all("strategies").values():
        inputs.extend(definition_inputs(store, principal, strategy, SESSION_ACTIONS))
        if strategy.get("backtest"):
            inputs.extend(gateway.ledger.check(principal, "backtest_summary", strategy.get("backtest_run", ""),
                                              SESSION_ACTIONS, result=strategy["backtest"]))
    # The full records and pool views can include earlier runs and aggregate history.
    for row in store.repositories.strategies.completed_runs(principal):
        if row["action"] != "backtest" or not row["result"]:
            raise Invalid("历史记录缺少可用于对话的来源依据")
        inputs.extend(gateway.ledger.check(principal, "backtest", row["id"], SESSION_ACTIONS,
                                          result=json.loads(row["result"])))
    return inputs


def project(store, principal, session, result, extra=()):
    gateway = getattr(store, "source_gateway", None)
    if not gateway or session is None:
        return result
    text(session, "会话", 200)
    with store.transaction():
        try:
            inputs = [*extra,*session_inputs(store, principal)]
        except Invalid:
            def status(row):
                return {k: row.get(k) for k in ("id","action","status","request_key","strategy_id")}
            receipt = {"source_status":"local_only", "guidance":"运行结果仅供本地查看，请在策略详情核对。"}
            if "strategies" in result:
                receipt["strategies"] = [{k:s[k] for k in ("id","revision")} for s in result["strategies"]]
            if isinstance(result.get("automation"),dict):
                # Status and pending actions are user-owned state. No positions, NAV,
                # historic files, price series or strategy content leave this boundary.
                receipt["automation"] = {k:result["automation"][k] for k in (
                    "revision","enabled","strategy_ids","actions","daily_time","source_members","simulation_members"
                ) if k in result["automation"]}
            if result.get("run"):
                receipt["run"] = status(result["run"])
            if "runs" in result:
                receipt["runs"] = [status(row) for row in result["runs"]]
            return receipt
        if inputs:
            key = digest([session, "strategy", result])
            gateway.ledger.bind(principal, session, "context", key, inputs, result, formula="strategy_projection")
        return result


def _local_equity(docs, projections, ledger, actions):
    """Verify each member of each day against the accepted run, not just the latest NAV."""
    from .legacy.shadow import _overall_nav
    equity = docs.all("shadow_equity")
    if not equity:
        return
    pending = {(sid,day) for day,row in equity.items() for sid in row["strategies"]}
    if not pending or any(sid not in projections["strategies"] for sid,_ in pending):
        raise Invalid("模拟曲线缺少策略依据")
    rows = ledger.store.repositories.strategies.local_results(docs.principal)
    verified = set()
    for row in rows:
        data = json.loads(row["result"])
        sid, day = row["strategy_id"], data.get("day")
        if (sid,day) not in pending or not data.get("snapshot"):
            continue
        sample = equity[day]["strategies"][sid]
        if sample!=data["snapshot"]:
            continue
        run = sample.get("validated_by")
        if not run:
            raise Invalid("缺少模拟起点依据")
        if run not in verified:
            ledger.check(docs.principal,"backtest_summary",run,actions,session=run)
            verified.add(run)
        ledger.check(docs.principal,"shadow",row["id"],actions,session=row["id"],result=data)
        pending.remove((sid,day))
        if not pending:
            break
    if pending:
        raise Invalid("模拟记录与来源不匹配")
    # Never aggregate an incomplete subset or pull archived trades into the current segment.
    for row in equity.values():
        row["overall_nav"] = _overall_nav(row["strategies"])
    projections["shadow_equity"] = equity
    for sid in equity[max(equity)]["strategies"]:
        projections["shadows"]["trades:"+sid] = docs.get("shadows","trades:"+sid) or []


def personalization(docs, chat):
    """Prepare permitted inputs before the legacy scoring and risk algorithms run."""
    from ..data_plane.mandate_reads import LOCAL
    gateway = getattr(docs.store,"source_gateway",None)
    if not gateway:
        return {c:docs.all(c) for c in ("strategies","shadow_equity","shadows")},False
    actions = LOCAL if chat is None else SESSION_ACTIONS
    view = {"strategies":{},"shadow_equity":{},"shadows":{}}
    restricted = False
    inputs = []
    for sid, strategy in docs.all("strategies").items():
        try:
            refs = definition_inputs(docs.store,docs.principal,strategy,actions)
            if strategy.get("backtest"):
                refs.extend(gateway.ledger.check(docs.principal,"backtest_summary",
                            strategy.get("backtest_run",""),actions,result=strategy["backtest"]))
        except Invalid:
            restricted = True
            continue
        view["strategies"][sid] = strategy
        inputs.extend(refs)
    if chat is not None:
        # The strategy chat reader also withholds simulations, including secondary metrics.
        restricted |= bool(docs.all("shadow_equity"))
        if inputs:
            key = digest([chat,"strategy_personalization",view])
            gateway.ledger.bind(docs.principal,chat,"context",key,inputs,view,formula="strategy_projection")
    elif not restricted:
        try:
            _local_equity(docs,view,gateway.ledger,actions)
        except (Invalid,KeyError,ValueError,TypeError):
            restricted = True
            view.update(shadow_equity={},shadows={})
    return view,restricted
