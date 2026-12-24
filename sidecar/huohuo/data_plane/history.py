"""Secondary reads require the original program-adopted inputs, including filters."""
from __future__ import annotations

import json

from ..contracts import Invalid, canonical
from ..execution import digest
from .evidence import SESSION_ACTIONS

DERIVATION = (*SESSION_ACTIONS, "retain", "derived")
SUMMARY_NOTE = "当时的原始依据已不完整，只能查看获准保留的摘要，无法完整复核。"


def gateway_for(repo):
    return getattr(getattr(repo, "core_store", None), "source_gateway", None)


def complete_inputs(ledger, principal, execution_id, result, actions):
    from ..execution import admitted_research
    from .watch_inputs import check_history
    # Missing permission on an input to a price comparison also invalidates
    # the derived summary. Do not turn that case into a summary-only read.
    check_history(ledger,principal,execution_id,actions)
    if not isinstance(result,dict) or not isinstance(result.get("evidence_ids"),list) or not result["evidence_ids"]:
        return False
    try:
        for eid in result["evidence_ids"]:
            r = admitted_research(ledger.store.repositories,principal,eid)
            if not r or r["execution_id"]!=execution_id:
                return False
            ledger.check(principal,"attempt",eid,actions,session=r["attempt_id"],result=json.loads(r["document"]))
        return True
    except (TypeError,ValueError):
        return False


def summary_only(body):
    return {"summary":body.get("summary"),"review_status":"summary_only","review_note":SUMMARY_NOTE}


def remember(ledger, principal, chat, kind, key, session, value, inputs):
    """One stable context per receipt, shared by execution and mandate readers."""
    partial = value.get("review_status")=="summary_only"
    # Retain a locator, never a second copy of the document. The ledger binds
    # this key, the chat and the content digest in the same membership receipt.
    identity = canonical([digest(chat),kind,key,session,partial])
    ledger.bind(principal, chat, "context", identity, inputs, value,
                formula="summary_only" if partial else "research_history")


def _origin(ledger, principal, chat, context, row):
    if context.startswith("["):
        try:
            owner,kind,key,attempt,partial = json.loads(context)
            if (owner==digest(chat) and kind in ("execution","attempt","review") and partial is False
                    and isinstance(key,str) and isinstance(attempt,str)):
                return kind,key,attempt
        except (ValueError,TypeError):
            pass
    else:
        # Older contexts kept only the hash. A matching document or source
        # alone is insufficient: reproduce the entire original identity.
        candidates = ledger.store.repositories.evidence.origins(principal, row["result_digest"], row["proof"])
        for kind,key,attempt in candidates:
            if digest([chat,kind,key,attempt])==context:
                return kind,key,attempt
    raise Invalid("历史研究缺少可核实的执行记录，请重新生成")


def verified_execution(ledger,principal,key,attempt,actions):
    row = ledger.store.repositories.executions.verified_result(principal, key, attempt)
    if not row or not row["result"]:
        raise Invalid("历史研究已失效，请重新生成")
    body = json.loads(row["result"])
    facts = ledger.check(principal,"execution",key,actions,session=attempt,result=body)
    if not complete_inputs(ledger,principal,key,body,actions):
        raise Invalid("历史研究缺少完整的原始依据，请重新生成")
    return facts,body


def _review_sources(ledger,principal,key,session,body,actions,inputs):
    if body.get("review_id")!=key:
        raise Invalid("历史建议和原回执不一致")
    known = set(map(digest,inputs))
    for ref in body.get("evidence_refs",[]):
        eid = ref["evidence_id"]
        raw = ledger.store.repositories.tools.result(principal, session, eid)
        if not raw or not raw[0] or digest(json.loads(raw[0]))!=ref["sha256"]:
            raise Invalid("历史建议引用的证据已变化，请重新核实")
        facts = ledger.check(principal,"tool",eid,actions,session=session,result=json.loads(raw[0]))
        if not set(map(digest,facts))<=known:
            raise Invalid("历史建议缺少原始资料依据")


def context_inputs(ledger,principal,chat,context,rows,*,actions=("evidence","derived","report")):
    from ..execution import admitted_research
    if any(row["formula"]=="summary_only" for row in rows):
        raise Invalid("这次研究只剩历史摘要，无法核实完整的交付依据")
    facts = ledger.check(principal,"context",context,actions,session=chat)
    if not any(row["formula"]=="research_history" for row in rows):
        return facts
    kind,key,attempt = _origin(ledger,principal,chat,context,rows[0])
    if kind=="execution":
        original,body = verified_execution(ledger,principal,key,attempt,actions)
    elif kind=="review":
        from ..research_review import REVIEW_TOOL
        saved = ledger.store.repositories.tools.result_for_tool(principal, attempt, key, REVIEW_TOOL)
        if not saved or not saved[0]:
            raise Invalid("历史研究建议已失效，请重新生成")
        body = json.loads(saved[0])
        original = ledger.check(principal,kind,key,actions,session=attempt,result=body)
        _review_sources(ledger,principal,key,attempt,body,actions,original)
    else:
        row = admitted_research(ledger.store.repositories,principal,key)
        if not row or row["attempt_id"]!=attempt:
            raise Invalid("历史研究依据已失效，请重新生成")
        verified_execution(ledger,principal,row["execution_id"],attempt,actions)
        body = json.loads(row["document"])
        original = ledger.check(principal,kind,key,actions,session=attempt,result=body)
    if digest(body)!=rows[0]["result_digest"] or set(map(digest,original))!=set(map(digest,facts)):
        raise Invalid("会话依据与原始研究不一致，请重新生成")
    return facts


def tool_inputs(gateway, principal, session, ids, *, whole_session=False):
    if not gateway:
        return []
    ledger = gateway.ledger
    if whole_session:
        ids = ledger.delivery_ids(principal, session, ids, "model_analysis")
    inputs = []
    if whole_session:
        for context in ledger.contexts(principal,session):
            rows = ledger.rows(principal,"context",context,session)
            inputs.extend(context_inputs(ledger,principal,session,context,rows,actions=DERIVATION))
    for eid in dict.fromkeys(ids):
        ledger.check(principal, "tool", eid, DERIVATION, session=session)
        row = ledger.store.repositories.tools.result(principal, session, eid)
        if not row or not row["result"]:
            raise Invalid("缺少可用的研究资料")
        inputs.extend(ledger.check(principal, "tool", eid, DERIVATION, session=session,
                                   result=json.loads(row["result"])))
    return inputs


def permitted(repo, principal, kind, key, session, encoded, actions=SESSION_ACTIONS, *, chat=None):
    if not encoded:
        return None
    gateway = gateway_for(repo)
    if not gateway:
        return json.loads(encoded)
    try:
        gateway.ledger.check(principal, kind, key, actions, session=session)
        body = json.loads(encoded)
        inputs = gateway.ledger.check(principal, kind, key, actions, session=session, result=body)
        if kind=="review":
            _review_sources(gateway.ledger,principal,key,session,body,actions,inputs)
        partial = kind=="execution" and not complete_inputs(gateway.ledger,principal,key,body,actions)
        if partial:
            body = summary_only(body)
        if chat is not None:
            # Include previously viewed results even if the model omits them from its report.
            remember(gateway.ledger,principal,chat,kind,key,session,body,inputs)
    except (Invalid, ValueError, TypeError):
        return None
    return body
