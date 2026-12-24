"""All explicitly selected listings precede optional cross-market filing checks."""
from ....contracts import canonical
from ...errors import SourceUnavailable
from ...issuer_links import eligible_call
from ..contracts import ToolCall, ToolRequest
from ..helpers import ok, unavailable
from . import listed_equity

_FIELDS = ("report_periods","missing_periods","start_date","end_date","as_of","truncated","unit_note",
           "disclosure_code","currency","coverage","complete","adjust","timezone","observed_at","issuer_review")


def _primary(member, name, code):
    from . import equity
    if eligible_call(member):
        if name == "financials_lookup":
            return equity.primary_income(member,member.entities[0],code), "financial_summary"
        if name == "announcement_search":
            return equity.single_disclosure(member,code,default_days=365), "announcements"
    return getattr(equity,name)(member), None


def _size(value):
    return len(canonical(value).encode())


def _brief(row,answer,used):
    facts = answer.data.get("records",[])
    row.update(status=answer.status,source=used["upstream"],connection_id=used["connection_id"],
               records=facts[:3],warnings=answer.warnings[:2],
               **{k:answer.data[k] for k in _FIELDS if k in answer.data})
    if len(facts)>3:
        row["truncated"]=True
    # Leave space for all 30 possible outcomes. Reduce whole rows, never split a
    # financial figure or remove its currency, period, or source from the record.
    while row["records"] and _size(row)>2800:
        row["records"].pop()
        row["truncated"]=True
    if facts and not row["records"]:
        row.update(status="gap",reason="SUMMARY_TOO_LARGE",complete=False)


def _supplement(items, row, member, answer, capability):
    from .issuer import review
    if row["status"] not in ("ok","empty") or "issuer_review" in row:
        return
    answer = review(member,answer,capability,default_days=365)
    linked = answer.data.get("issuer_review",{"status":"unavailable"})
    if linked["status"]=="both":
        linked = dict(linked)
        if "comparisons" in linked:
            linked["comparisons"] = linked["comparisons"][:len(row["records"])]
            other = linked["complement"]
            linked["complement"] = {k:other[k] for k in ("code","market","disclosure_code","missing_periods") if k in other}
            linked["complement"]["records"] = other.get("records",[])[:3]
            if len(other.get("records",[]))>3:
                linked["complement"]["truncated"] = True
    row["issuer_review"]=linked
    if _size(items)>90_000:
        row["issuer_review"]={"status":"oversize"}
    elif linked["status"]=="both":
        row["status"]=answer.status


def execute(call):
    gateway = getattr(call.ctx,"data_plane_gateway",None)
    run = gateway.current if gateway else None
    if not run or "batch" not in run.actions or not call.entities:
        return unavailable(call,"需要已确认对象和本次批量查询范围。")
    items, later = [], []
    for entity in call.entities:
        code = entity.entity_id.rsplit(":",1)[-1]
        for name in call.params["queries"]:
            row = {"code":code,"query":name,"market":listed_equity.market_of(entity)}
            args = ({"periods":call.params.get("periods",2)} if name == "financials_lookup"
                    else {"days":call.params.get("days",7),"limit":3})
            request = ToolRequest(tool_id=name,entity_ids=[entity.entity_id],params=args)
            member = ToolCall(request,[entity],call.ctx)
            failures = len(run.failures)
            try:
                with run.step() as reads:
                    answer, capability = _primary(member,name,code)
                if answer.status in ("ok","empty") and reads:
                    _brief(row,answer,reads[0])
                    if capability:
                        later.append((row,member,answer,capability))
                else:
                    row.update(status="gap",reason="UNVERIFIED_RESPONSE")
            except (SourceUnavailable,ValueError) as error:
                reason = run.failures[-1] if len(run.failures)>failures else getattr(error,"code","UNVERIFIED_RESPONSE")
                pending = reason in ("RATE_LIMITED","BUDGET_EXHAUSTED","CANCELLED")
                row.update(status="pending" if pending else "gap",reason=reason)
            items.append(row)
    for entry in later:
        _supplement(items,*entry)
    pending = sum(x["status"]=="pending" for x in items)
    gaps = sum(x["status"]=="gap" for x in items)
    incomplete = any(x.get("complete") is False or x.get("missing_periods") or x.get("truncated")
                     or x.get("issuer_review",{}).get("status") not in (None,"both","unpaired") for x in items)
    return ok(call,records=items,source="data_plane",
              data={"pending":pending,"gaps":gaps,"complete":not (pending or gaps or incomplete)},
              warnings=["每项最多展示三条摘要。待查与来源缺口不代表没有记录。"
                        "联读只核对公司披露，重复金额只计一次，具体差异原因须另核原文。"])
