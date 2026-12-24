"""Common receipt path for research and market chat. The host never receives a restricted body."""
import json

from ..contracts import Invalid, canonical
from .contracts import ProviderUnavailableError
from .evidence import SESSION_ACTIONS, content_upstreams, limited

# Only local projections and validated identity lookups may be served without a source receipt.
_LOCAL = frozenset(("security_lookup","fund_lookup","benchmark_lookup","portfolio_lookup","watchlist_lookup",
                    "strategy_pool_lookup","strategy_attribution_lookup","strategy_evolution_preview",
                    "industry_chain_lookup","event_monitor_setup"))
# Necessary, bounded facts, not an exportable copy of the series.
_FACTS = ("code","date","as_of","currency","close","price","period","metric","published_at","title")
_TABLE_FIELDS = (*_FACTS,"name","cost","rate","note","open","high","low","volume","amount",
                 "value","unit","change_percent","previous_close","instrument_key","adjustment")
_FILTERS = frozenset(("sector_ranking_lookup","sector_fund_flow_lookup","etf_ranking_lookup",
                      "style_constituents_lookup","index_constituents_lookup","theme_constituents_lookup",
                      "limit_pool_lookup","industry_chain_lookup"))


def _uses(db, key, tool, sources, fields):
    """Use the executed request and capability, never the model's description of its inputs."""
    market = {}
    if tool=="query_market":
        row = db.tools.request(key)
        market = json.loads(row[0]) if row else {}
    for source in sources:
        capability = source["capability"]
        if capability=="market_scan":
            kind = market.get("kind")
            if kind not in {"gainers","volume_ratio","limit","turnover","amount"}:
                kind = "selection"
            yield source,"filter",fields,"market_scan."+kind
        elif tool in _FILTERS or capability in ("company_universe","issuer_directory","trading_calendar"):
            yield source,"filter",fields,tool
        elif market.get("operation")=="technical":
            yield source,"calculation",fields,"market.technical"
        elif capability=="quote_snapshot" and market.get("operation") in ("quotes","brief"):
            yield source,"value",fields,"market.quotes"
        elif (tool=="quote_history" and capability in ("quote_snapshot","daily_ohlcv")
              or tool=="research_batch" and capability=="daily_ohlcv"
              or tool=="overseas_quote_lookup" and capability=="hk_quote"):
            yield source,"value",fields,"market.history"
        else:
            yield source,"value",fields,""


def _receipt(key,result,*,retain=False):
    receipt = {"status":result["status"],"tool_id":result.get("tool_id","query_market"),
               "evidence_id":key,"request_id":key,"data":{},"receipt_version":1,
               "detail_retained":False}
    fields = set()
    data = result.get("data") or {}
    if retain and receipt["tool_id"] == "index_performance_lookup":
        # Normalize the two reader shapes before narrowing the receipt. Do not
        # preserve unverified symbols, arbitrary columns or the response body.
        from ..deliverables.index_report import daily_points
        rows = data.get("records")
        name, code = data.get("index_name"), data.get("index_code")
        if (isinstance(rows, list) and 1 <= len(rows) <= 500 and isinstance(name, str)
                and 0 < len(name) <= 100 and isinstance(code, str) and 0 < len(code) <= 50):
            try:
                points = daily_points(data)
            except (Invalid, TypeError, ValueError):
                retain = False
            else:
                data = {**data, "records":[{"date":day,"close":value} for day,value in points]}
                receipt["data"].update(index_name=name, index_code=code)
                fields.update(("index_name","index_code"))
        else:
            retain = False
    for name in ("records","items"):
        rows = data.get(name)
        if isinstance(rows,list) and rows and isinstance(rows[0],dict):
            # A separate grant may keep a bounded table of named business values.
            # Never save arbitrary columns, nested records or a supplier response.
            keep = retain and len(rows) <= 500 and all(isinstance(row,dict) for row in rows)
            keys = _TABLE_FIELDS if keep else _FACTS
            table = [{k:row[k] for k in keys if k in row and (
                         row[k] is None or type(row[k]) in (int,float) or
                         isinstance(row[k],str) and len(row[k]) <= 120)}
                     for row in (rows if keep else rows[:1])]
            if any(table):
                receipt["data"][name] = table
                fields.update(k for row in table for k in row)
                receipt["detail_retained"] = keep
                receipt["data"]["covered_count"] = data.get("covered_count",len(rows))
                receipt["data"]["retained_count"] = len(table)
        elif rows == []:
            receipt["data"][name] = []
    return receipt,fields


def replay(gateway,principal,session,key,encoded,tool_id,*,delivery=False):
    if not encoded:
        return {"status":"unavailable","error":"原调用未完成，请明确重试","evidence_id":key}
    if gateway is None:
        return json.loads(encoded)
    bound = gateway.ledger.store.repositories.evidence.tool_has_uses(principal, key, session)
    if bound:
        try:
            gateway.ledger.check(principal,"tool",key,SESSION_ACTIONS,session=session)
            receipt = json.loads(encoded)
            inputs = gateway.ledger.check(principal,"tool",key,SESSION_ACTIONS,session=session,result=receipt)
        except (Invalid, ValueError):
            return limited(key,"SOURCE_CHANGED")
        if delivery:
            return receipt
        if receipt.get("detail_retained"):
            receipt,_ = _receipt(key,receipt)
        return {**receipt, "replayed": True, "content_upstreams":content_upstreams(inputs),
                "warnings":["原调用已处理，仅显示获准保留的必要事实。需要重新查询时请发起新请求。"]}
    if tool_id not in _LOCAL:
        return limited(key,"NO_REUSABLE_EVIDENCE")
    saved = json.loads(encoded)
    if saved.pop("local_receipt_version", None) != 1:
        return limited(key, "NO_REUSABLE_EVIDENCE")
    return saved


def finish(repo,gateway,run,principal,session,key,tool_id,result,*,check_subjects=None,summary_dates=()):
    """Caller has already reserved the immutable call id. Commit result and inputs together."""
    if run is None:
        with repo.session(True) as db:
            if check_subjects:
                check_subjects()
            db.tools.replace_result(canonical(result), key)
        return result
    ledger = gateway.ledger
    receipt = result
    with repo.session(True) as db:
        if ledger.store.repositories is not db:
            raise Invalid("研究工具与来源依据必须使用同一业务库")
        # A confirmation may have been replaced during the provider call. Do
        # this under the same write transaction as evidence admission.
        if check_subjects and run.sources:
            try:
                check_subjects()
            except Invalid:
                rejected = {"status":"unavailable","data":{},"evidence_id":key,"reason":"CONFIRMATION_CHANGED",
                            "error":"研究对象已改选或确认已失效，请按最新选择重新查询。"}
                db.tools.finish(canonical(rejected), key)
                return rejected
        if run.sources and result.get("status") in ("ok","empty","partial"):
            try:
                run.check()
                ledger.authorize(principal,run.sources,SESSION_ACTIONS)
            except (Invalid,ProviderUnavailableError):
                receipt = result = limited(key,"SOURCE_CHANGED")
            else:
                try:
                    ledger.authorize(principal,run.sources,("retain","raw_export"))
                    retain = True
                except Invalid:
                    retain = False
                receipt,fields = _receipt(key,result,retain=retain)
                sources = run.sources
                if tool_id in ("quote_history","research_batch","overseas_quote_lookup"):
                    from .revision_keys import history_projection
                    sources = [history_projection(ledger,principal,s,result.get("data") or {},
                               batch=tool_id=="research_batch",summary_dates=summary_dates) for s in sources]
                uses = list(_uses(db,key,tool_id,sources,fields))
                ledger.bind_inputs(principal,session,"tool",key,uses,receipt)
                result["content_upstreams"] = content_upstreams(run.sources)
                result["data_sources"] = [
                    {**{k:item[k] for k in ("connection_id","adapter_id","market","capability","upstream","revision")},
                     "role":role,**({"formula":formula} if formula else {})}
                    for item,role,_,formula in uses]
        elif tool_id not in _LOCAL:
            reason = run.failures[-1] if run.failures else "UNVERIFIED_SOURCE"
            if reason.startswith("SCOPE_") or reason in ("SOURCE_CHANGED","RECIPIENT_DENIED","FIELDS_DENIED"):
                result = limited(key,reason)
            else:
                result = {"status":"unavailable","data":{},"evidence_id":key,"reason":reason,
                          "error":"本次资料未能完整核实，请检查来源或缩小区间。"}
            receipt = result
        elif not run.sources:
            receipt = {**receipt, "local_receipt_version": 1}
        db.tools.finish(canonical(receipt), key)
    if run.sources and result.get("status") in ("ok","empty","partial"):
        try:
            run.check()
            ledger.authorize(principal,run.sources,SESSION_ACTIONS)
        except (Invalid,ProviderUnavailableError):
            return limited(key,"SOURCE_CHANGED")
    return result
