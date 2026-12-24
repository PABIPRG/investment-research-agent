"""Resolve report dependencies from actual admitted uses, before touching any content."""
from __future__ import annotations

import json

from ..contracts import Invalid
from ..execution import digest
from .dependencies import session_ids
from .evidence import content_upstreams
from .history import context_inputs

# Earlier manifests did not distinguish program headings from model text,
# or record every historical review used by another conversation.
DELIVERY_VERSION = 4


def plan(ledger, principal, session, kind, ids, columns):
    ids = ledger.delivery_ids(principal,session,ids,kind)
    filters = []
    if kind=="evidence":
        # A screening step controls which securities appear, even if none of
        # its columns is selected. Unrelated raw tables remain independent.
        for key in session_ids(ledger.store.repositories,principal,session,"tool"):
            if key not in ids and any(r["role"]=="filter" for r in ledger.rows(principal,"tool",key,session)):
                filters.append(key)
    return {"version":DELIVERY_VERSION,"kind":kind,"columns":columns,"ids":ids,
            **({"analysis_text_version":1} if kind=="model_analysis" else {}),
            "filters":filters,"contexts":ledger.contexts(principal,session)}


def _describe(row):
    source = json.loads(row["reference_json"])
    # No account name, custom endpoint, parameters, raw provider labels,
    # credential revision or complete source object belongs in a file.
    description = {k:source[k] for k in ("market","capability","upstream","adjustment","start_date","end_date",
                          "as_of","fetched_at") if source.get(k)}
    description.update(role=row["role"],channel=source["adapter_id"])
    if row["formula"]:
        description["formula"] = row["formula"]
    if source.get("result_digest"):
        description["version"] = source["result_digest"][:16]
    return description


def verify(ledger,principal,session,delivery,sources=None,*,notes=False):
    kind = delivery["kind"]
    if delivery.get("version")!=DELIVERY_VERSION or kind not in ("evidence","model_analysis","report"):
        raise Invalid("旧成果无法核实表头和跨会话依据，请重新生成")
    if set(delivery["columns"])-set(delivery["ids"]):
        raise Invalid("分析文件缺少可核实的计算或字段依据，请重新生成")
    verified, by_id, descriptions = [], {}, {}
    def include(facts, rows):
        verified.extend(facts)
        if notes:
            for row in rows:
                item = _describe(row)
                descriptions[digest(item)] = item

    for context in delivery.get("contexts",[]):
        rows = ledger.rows(principal,"context",context,session)
        include(context_inputs(ledger,principal,session,context,rows),rows)
    for key in delivery.get("filters",[]):
        facts = ledger.check(principal,"tool",key,("evidence","derived","report"),session=session,
                             result=sources[key] if sources is not None else None)
        include(facts,ledger.rows(principal,"tool",key,session))
    for eid in delivery["ids"]:
        if kind=="model_analysis" and eid in delivery["columns"]:
            if delivery["columns"][eid]!=["covered_count"]:
                raise Invalid("分析表的计算依据无效")
            ledger.check(principal,"tool",eid,("compute","derived","report"),session=session)
        if kind in ("report","model_analysis") and ledger.store.repositories.evidence.attempt_manifest(principal, eid):
            if kind == "report" and eid in delivery["columns"]:
                raise Invalid("研究回执仅用于分析，导出明细请引用原始工具回执")
            facts = ledger._research_inputs(principal,eid,sources)
            rows = ledger.rows(principal,"attempt",eid)
            if notes:
                execution = ledger.store.repositories.executions.attempt_owner(rows[0]["session"])[0]
                rows += ledger.rows(principal,"execution",execution)
        else:
            rows = ledger.rows(principal,"tool",eid,session)
            # The delivery note always requires its own report grant, including
            # for a raw table. Raw access is checked only for the actual values.
            facts = ledger.check(principal,"tool",eid,("evidence","report"),session=session,
                                 result=sources[eid] if sources is not None else None)
            if kind=="evidence" or (kind=="report" and eid in delivery["columns"]):
                fields = delivery["columns"].get(eid,[])
                value_rows = [r for r in rows if r["role"] in ("value","calculation")] or rows
                if not fields or any(set(fields)-set(json.loads(r["fields_json"])) for r in value_rows):
                    raise Invalid("原始资料超出已核实的字段范围")
                ledger.authorize(principal,[json.loads(r["reference_json"]) for r in value_rows],
                                 ("evidence","raw_export"),fields=fields)
            filters = [json.loads(r["reference_json"]) for r in rows if r["role"]=="filter"]
            if filters and (kind!="evidence" or any(row["role"]!="filter" for row in rows)):
                ledger.authorize(principal,filters,("derived",))
        include(facts,rows)
        by_id[eid] = content_upstreams(facts)
    return content_upstreams(verified),by_id,list(descriptions.values())
