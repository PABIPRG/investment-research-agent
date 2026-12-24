"""Attach verified complementary company disclosures to a usable primary answer."""
from dataclasses import replace

from ....contracts import Invalid, canonical
from ....data_plane.contracts import ProviderUnavailableError
from ...errors import SourceUnavailable
from ...issuer_comparison import disclosure_events, financial_comparison
from ...issuer_links import matching_filings, resolve_link
from ..helpers import entity_code
from . import listed_equity

_REASON = {
    "restricted":"另一市场的资料或名录使用范围尚未核实，仅列出当前可用结果。",
    "unpaired":"未核实另一市场的上市关系，按已确认证券独立研究。",
    "unverified":"两地上市关系、股类或有效期待核对，保留已确认一侧。",
    "unavailable":"补充资料暂不可用，不能据此判断另一市场没有披露。",
    "oversize":"两地资料较多，仅展示已确认一侧。请缩小查询区间或条数。",
}


def _gap(answer, status):
    answer.data["issuer_review"] = {"status":status}
    answer.warnings.append(_REASON[status])
    return answer


def review(call, answer, capability, *, default_days=None):
    if answer.status not in ("ok", "empty"):
        return answer
    # The longest direct listing request has a 7s connect + 10s read timeout.
    # Stop starting optional reads early enough to finish the selected side.
    try:
        with call.ctx.data_plane_gateway.current.step(reserve=18):
            return _review(call,answer,capability,default_days)
    except ProviderUnavailableError:
        return _gap(answer,"unavailable")


def _review(call, answer, capability, default_days):
    from .equity import single_disclosure
    try:
        status, peer, relationship = resolve_link(call,answer,capability)
    except (Invalid,ProviderUnavailableError,SourceUnavailable,ValueError,KeyError):
        return _gap(answer, "unverified")
    if not peer:
        return _gap(answer,status)
    other = replace(call, entities=[peer])
    try:
        if capability == "financial_summary":
            linked = listed_equity.income(other,peer)
        else:
            linked = single_disclosure(other,entity_code(peer),default_days=default_days)
        if linked.status not in ("ok","empty"):
            return _gap(answer,"unavailable")
    except (ProviderUnavailableError,SourceUnavailable,ValueError,KeyError):
        return _gap(answer,"unavailable")
    gateway = call.ctx.data_plane_gateway
    if relationship["expires_at"] <= gateway.registry._clock():
        return _gap(answer,"unverified")
    gateway.current.confirmed_entity(call.entities[0].entity_id)
    a,h = (answer,linked) if listed_equity.market_of(peer)=="HKEX" else (linked,answer)
    review = {"status":"both","relationship":relationship,
              "price_comparison":{"status":"unknown","reason":"仅核对公司披露，未核实两地同期报价、交易状态与汇率。"}}
    a_rows, h_rows = a.data.get("records",[]), h.data.get("records",[])
    if capability=="financial_summary":
        # These references belong to the same statement provider, independent
        # of the CNINFO key used to discover the pair.
        if len({r["issuer_ref"] for r in a_rows + h_rows if r.get("issuer_ref")}) > 1:
            return _gap(answer,"unverified")
        review["complement"] = linked.data
        review["comparisons"] = financial_comparison(a_rows,h_rows)
        note="按两份合并利润表逐期核对。重复金额只计一次，不相加、平均或据此推断差异原因。"
    else:
        if not matching_filings(linked.data.get("records", []), relationship["issuer_id"].removeprefix("cninfo:")):
            return _gap(answer,"unverified")
        review["events"] = disclosure_events(a_rows,h_rows,relationship,[a.data.get("name"),h.data.get("name")])
        review["coverage"] = {m:{k:r.data.get(k) for k in ("disclosure_code","complete","matching_count","truncated")}
                              for m,r in (("CN",a),("HKEX",h))}
        note="按事件归并，保留更正与各份出处。只读取了标题、时间和链接，不能据此推断正文金额或原因。"
    if len(canonical([answer.data,review]).encode()) > 86_000:
        return _gap(answer,"oversize")
    answer.data["issuer_review"] = review
    answer.warnings.extend([note, *linked.warnings])
    if answer.status == "empty" and linked.status == "ok":
        answer.status = "ok"
    return answer
