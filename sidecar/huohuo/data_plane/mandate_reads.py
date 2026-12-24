"""History aliases must not bypass the checks on the originating execution."""
from __future__ import annotations

import json

from ..contracts import Invalid
from .evidence import SESSION_ACTIONS
from .history import complete_inputs, remember, summary_only

LOCAL = ("query","local","evidence","derived")
UNAVAILABLE = "当前资料源或使用范围已改变，保留记录，暂不展示内容。"


def _reminder_access(store, job_id, actions):
    # Clock reminders are completed directly, without an execution. A missing
    # join on its own never proves a job was independent of market data.
    row = store.repositories.jobs.reminder_inputs(job_id)
    if not row:
        return False
    policy = json.loads(row["contact_policy_json"])
    if not isinstance(policy,dict) or policy.get("mode") != "due_reminder":
        return False
    schedule = policy.get("schedule",{})
    if not isinstance(schedule,dict):
        return False
    if not schedule.get("trading_days_only"):
        return True
    sources = store.source_gateway.ledger.check(row["principal_id"],"decision",row["decision_id"],
                                                actions,session=job_id)
    return bool(sources) and all(s.get("capability")=="trading_calendar" for s in sources)


def _access(store, job_id, actions, chat=None):
    """Only a fully reviewable result may expose a comparison, decision or notification."""
    gateway = getattr(store,"source_gateway",None)
    if not gateway:
        return True, None
    row = store.repositories.jobs.bound_result(job_id)
    try:
        if not row:
            return _reminder_access(store,job_id,actions), None
        if not row["result"]:
            return False, None
        body = json.loads(row["result"])
        sources = gateway.ledger.check(row["principal"],"execution",row["execution_id"],actions,
                                       session=row["current_attempt"],result=body)
        full = complete_inputs(gateway.ledger,row["principal"],row["execution_id"],body,actions)
    except (ValueError,TypeError):
        return False, None
    summary = None if full else summary_only(body)
    if chat is not None:
        remember(gateway.ledger,row["principal"],chat,"execution",row["execution_id"],
                 row["current_attempt"],summary or body,sources)
    return full, summary


def allowed(store, job_id, actions=LOCAL, *, chat=None):
    return _access(store,job_id,SESSION_ACTIONS if chat is not None else actions,chat)[0]


def signal_record(store, queue):
    from ..strategies.storage import Documents
    from ..strategies.signals import notification_facts
    from ..notifications.presentation import strategy_signal_message

    owner = queue["principal"]
    signal = store.repositories.signals.find(owner, queue["source_id"])
    if not signal or queue["decision_id"]!="signal:"+queue["source_id"]:
        raise Invalid(UNAVAILABLE)
    docs = Documents(store,owner)
    strategy = docs.get("strategies",signal["strategy_id"])
    if not strategy:
        raise Invalid(UNAVAILABLE)
    expected = notification_facts({**dict(signal),"strategy_name":strategy["name"]})
    if strategy_signal_message(expected)!={"title":queue["title"],"body":queue["body"]}:
        raise Invalid(UNAVAILABLE)
    return docs,strategy,expected


def visible_notification(store, row):
    gateway = getattr(store,"source_gateway",None)
    if not gateway:
        return True
    if row["source_kind"]=="mandate":
        job = store.repositories.notifications.decision_job(row["research_decision_id"])
        return bool(job and allowed(store,job[0]))
    if row["source_kind"]=="strategy_signal":
        try:
            _,_,facts = signal_record(store,row)
            gateway.ledger.check(row["principal"],"decision",row["decision_id"],LOCAL,result=facts)
        except (Invalid,ValueError,TypeError):
            return False
    return True


def hide_notification(item):
    # A sent message keeps its delivery state. The decision and the rendered
    # text are both derived from the same input, including on a receipt replay.
    item.update(decision_detail=UNAVAILABLE,condition_result=None,reason_code="source_unavailable",
                message_title="历史通知",title="",message_body=UNAVAILABLE,body="",source_status="unavailable")


def filter_results(store, principal, view, *, local=False, chat=None):
    gateway = getattr(store,"source_gateway",None)
    if not gateway:
        return view
    actions = LOCAL if local else SESSION_ACTIONS
    if view.get("t_trade"):
        from .watch_inputs import filter_view
        filter_view(store,principal,view,actions,chat)
    cache = {}

    def visible(job_id):
        if job_id not in cache:
            cache[job_id] = _access(store,job_id,actions,chat)
        return cache[job_id][0]

    for r in view.get("results",[]):
        if not visible(r["job_id"]):
            for field in ("structured_result_json","change_summary","contact_suggestion_json"):
                r.pop(field,None)
            r["structured_result"] = cache[r["job_id"]][1] or {"source_status":"unavailable"}
    for d in view.get("decisions",[]):
        if not visible(d["job_id"]):
            partial = cache[d["job_id"]][1]
            d.update(detail=partial["review_note"] if partial else UNAVAILABLE, research_conclusion=None,
                     condition_result="unknown",evidence_ref=None)
    for notice in view.get("notifications",[]):
        if notice.get("source_kind") != "mandate":
            continue
        decision = store.repositories.notifications.decision_job(notice.get("research_decision_id"))
        if not decision or not visible(decision[0]):
            hide_notification(notice)
    for item in view.get("executions",[]):
        job = store.repositories.jobs.execution_job(item["execution_id"])
        if not job or not visible(job[0]):
            item.pop("research_conclusion",None)
            item.pop("question",None)
            summary = cache[job[0]][1] if job else None
            item.update(result=summary,source_status="summary_only" if summary else "unavailable")
            item.pop("has_uncertain_judgements",None)
            item.pop("evidence_count",None)
        elif (item.get("result") or {}).get("evidence_ids"):
            if not complete_inputs(gateway.ledger,principal,item["execution_id"],item["result"],actions):
                item.pop("research_conclusion",None)
                item["result"] = summary_only(item["result"])
    baseline = view.get("baseline")
    if baseline:
        job = store.repositories.jobs.execution_job(baseline.get("execution_id"))
        if not job or not visible(job[0]):
            view["baseline"] = None
    for ev in view.get("evidence",[]):
        if "evidence_id" not in ev:
            continue
        try:
            raw = {k:v for k,v in ev.items() if k not in ("evidence_id","attempt_id","attempt_status","execution_id")}
            inputs = gateway.ledger.check(principal,"attempt",ev["evidence_id"],actions,
                                          session=ev.get("attempt_id"),result=raw)
        except Invalid:
            identity = {k:ev[k] for k in ("evidence_id","attempt_id","attempt_status") if k in ev}
            ev.clear()
            ev.update(identity,status="unavailable",source_status="unavailable")
        else:
            if chat is not None:
                remember(gateway.ledger,principal,chat,"attempt",ev["evidence_id"],ev["attempt_id"],raw,inputs)
    return view
