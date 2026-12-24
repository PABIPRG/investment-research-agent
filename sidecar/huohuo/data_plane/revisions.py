"""Read-only reverse lookup of a correction against program-adopted dependencies."""
from __future__ import annotations

from datetime import date
import json
import re

from ..contracts import Invalid
from ..execution import admitted_research
from .evidence import SESSION_ACTIONS, SourceLedger
from .history import context_inputs, verified_execution
from .revision_keys import FIELDS, QUOTE_TYPES
from .providers.common import parse_day

PAGE_SIZE = 20
VERSION = re.compile(r"(?:[0-9a-f]{16}|[0-9a-f]{64})")


def _validate(body):
    required = {"action","connection_id","market","symbol","trade_date","field"}
    if not required <= body.keys() or body.keys()-required-{"source_version","page"}:
        raise Invalid("请指定连接、市场、证券代码、交易日和更正字段")
    if not all(isinstance(body[k],str) for k in body if k!="page"):
        raise Invalid("请核对更正资料的查询条件")
    market, symbol, day = body["market"], body["symbol"], body["trade_date"]
    if market not in ("CN","BSE","HKEX") or not re.fullmatch(
            r"[0-9]{5}" if market=="HKEX" else r"[0-9]{6}",symbol):
        raise Invalid("港股需填五位代码，沪深和北交所需填六位代码")
    try:
        if date.fromisoformat(day).isoformat()!=day:
            raise ValueError()
    except ValueError:
        raise Invalid("请用年-月-日填写有效的交易日") from None
    page = body.get("page",1)
    if type(page) is not int or not 1 <= page <= 100000 or body["field"] not in FIELDS:
        raise Invalid("请核对页码和更正字段")
    if "source_version" in body and not VERSION.fullmatch(body["source_version"]):
        raise Invalid("请填写原资料版本的 16 位或 64 位编号")


def _fields(row,source,symbol,columns):
    """Empty means unknown. The retained display table cannot exclude hidden inputs."""
    used = set(json.loads(row["fields_json"]))
    formula = row["formula"]
    present = source.get("market_fields",{})
    if formula.startswith("market_scan."):
        # A raw report may use a ranking only to choose its components. In
        # that case retain just the actual predicates and the selected columns.
        if not source.get("scan_fields"):
            return set()
        used = set(source["scan_fields"])
        used.update(columns if columns is not None else present.get(symbol,()))
    elif formula.endswith("_lookup"):
        return set()
    elif columns and row["role"]=="value" and formula in ("","market.quotes","market.history"):
        # A raw table is a deterministic projection. Its filters and calculations
        # still use their original inputs, not the columns selected for display.
        used = set(columns)
    elif formula in ("market.quotes","market.technical","market.history"):
        used = set(present.get(symbol,())) if symbol else set().union(*present.values())
    elif not formula and row["kind"]=="tool" and "batch" in source.get("actions",()):
        # Old batches saved only outer fields such as code and currency.
        # The provider response may also include dates omitted by the tool.
        return set()
    elif not source.get("sessions") and row["kind"]=="tool" and row["role"]=="value":
        # Older tool receipts often kept the close but dropped volumes.
        # Only an explicit projection above can exclude the other fields.
        return set()
    return used or set(source.get("program_fields",()))


def _canonical(fields):
    # The screener's amount_yi (亿元) and a bar's amount are turnover
    # *value*. Neither is the number of shares traded.
    return {"amount" if k=="amount_yi" else k for k in fields}


def match(row,source,fields,market=None,symbol=None,trade_date=None,source_version=None,*,columns=None):
    """Exclude only provable mismatches. A range alone does not prove membership."""
    if market and source.get("market") != market:
        return None
    if symbol or trade_date:
        if source.get("capability") not in QUOTE_TYPES or source.get("asset_class")=="index":
            return None
    fields = _canonical(fields)
    used = _canonical(_fields(row,source,symbol,columns))
    if row["formula"]=="market.history" and "field_days" in source:
        present = source["market_fields"]
        available = set(present.get(symbol,())) if symbol else set().union(*present.values())
        if not available or fields and fields.isdisjoint(available):
            return None
        if (columns is not None and trade_date and "display_days" in source
                and trade_date not in source["display_days"]):
            return None
    if fields and used and not used.intersection(fields):
        return None
    if fields and trade_date and used:
        sparse = source.get("field_days",{})
        if all(k in sparse and trade_date not in sparse[k] for k in used.intersection(fields)):
            return None
    certain = not fields or bool(used)
    if source_version:
        version = source.get("result_digest")
        if version and not version.startswith(source_version):
            return None
        certain = certain and bool(version)
    sessions = source.get("sessions")
    if symbol and sessions and symbol not in sessions:
        # A scan returns a shortlist. An omitted security might still have
        # participated in ranking. A single-series response has no such ambiguity.
        if source["capability"]!="market_scan":
            return None
        certain = False
    if symbol and not sessions:
        certain = False
    if trade_date:
        days = sessions.get(symbol) if sessions and symbol else None
        if days:
            if trade_date not in days:
                return None
            if (len(days)>1 and "field_days" not in source and fields=={"amount"}
                    and (row["formula"] in ("market.technical","market.history") or source.get("program_fields"))):
                # Earlier receipts recorded turnover for the whole period.
                certain = False
        else:
            coverage = source.get("coverage") or {}
            start = parse_day(coverage.get("first") or source.get("start_date"))
            end = parse_day(coverage.get("last") or source.get("end_date"))
            if (start and trade_date < start) or (end and trade_date > end):
                return None
            certain = False
    return "used" if certain else "possible"


def _roles(row,source,field,day,columns):
    # Indicator inputs are close, high, low and volume. Open and turnover
    # survive in the returned bars but never enter compute_indicators.
    technical = (row["formula"]=="market.technical" or
                 source["capability"]=="daily_ohlcv" and source.get("program_fields") and not row["formula"])
    if technical and field in ("open","amount"):
        return ("value",)
    if columns is None and field=="close" and day in source.get("summary_close_days",()):
        return ("calculation","value") if day in source["display_days"] else ("calculation",)
    return (row["role"],)


class _Lookup:
    def __init__(self,registry,principal,body):
        self.ledger = SourceLedger(registry)
        self.principal = principal
        self.db = registry.store.repositories
        self.chat = body["action"]=="revision_chat"
        self.actions = SESSION_ACTIONS if self.chat else ("query","local","evidence")
        self.cid = body["connection_id"]
        self.field,self.symbol,self.day = body["field"],body["symbol"],body["trade_date"]
        self.market = body["market"]
        self.criteria = ((self.field,),self.market,self.symbol,self.day,body.get("source_version"))
        self.results = {}
        self.incomplete = bool(self.db.evidence.incomplete_sets(principal))
        self.cache = {}
        self.authorized = set()

    def _checked(self,kind,key,session=None):
        identity = (kind,key)
        if identity not in self.cache:
            rows = self.ledger.rows(self.principal,kind,key)
            sources = [(row,json.loads(row["reference_json"])) for row in rows]
            # Each adopted proof is checked once per read snapshot. A proof
            # appearing in two different results still needs both memberships.
            pending = {r["proof"]:s for r,s in sources if r["proof"] not in self.authorized}
            if pending:
                self.ledger.authorize(self.principal,pending.values(),self.actions)
                self.authorized.update(pending)
            if kind=="execution":
                verified_execution(self.ledger,self.principal,key,rows[0]["session"],self.actions)
            if kind=="context":
                context_inputs(self.ledger,self.principal,rows[0]["session"],key,rows,actions=self.actions)
            self.cache[identity] = sources
        sources = self.cache[identity]
        if session is not None and sources[0][0]["session"]!=session:
            raise Invalid("依据不属于这份交付")
        return sources

    def _mandate(self,kind,key,row,source):
        # A follow-up observation can cite the price of a *different*
        # mandate. Resolve the consumer from its job, not from that price.
        if kind=="execution":
            binding = self.db.jobs.execution_binding(key)
            if binding and binding["principal"]==self.principal:
                return binding["mandate_id"],binding["revision"]
        if kind=="decision":
            job = self.ledger.store.get_job(row["session"])
            if job:
                return job.mandate_id,job.mandate_revision
        if kind in ("source_event","schedule","condition"):
            target = source.get("target","")
            if target.startswith("mandate/"):
                return target.removeprefix("mandate/"),source.get("mandate_revision")
        return None

    def _add(self,kind,key,uses,*,title=None,at=None):
        for row,source,columns in uses:
            if source["connection_id"]!=self.cid or source.get("market")!=self.market:
                continue
            if source["capability"]=="hk_quote" and not source.get("sessions") and row["kind"]=="tool":
                # Older HK receipts have no date keys. The admitted tool's
                # original request can still exclude a different counter.
                previous = self.db.tools.request(row["object_id"])
                args = json.loads(previous[0]) if previous else None
                code = args.get("code") if isinstance(args,dict) else None
                if not isinstance(code,str) or not re.fullmatch(r"[0-9]{5}",code):
                    raise Invalid("无法核实旧港股行情的交易柜台")
                if code!=self.symbol:
                    continue
            status = match(row,source,*self.criteria,columns=columns)
            if not status:
                continue
            identity = kind,key
            name = title
            consumer = self._mandate(kind,key,row,source)
            if consumer:
                mid,revision = consumer
                mandate = self.ledger.store.get_mandate(mid,principal_id=self.principal)
                if not mandate:
                    raise Invalid("委托归属无法核实")
                identity = "mandate",mid
                if revision and not self.chat:
                    saved = self.ledger.store.get_revision(mid,revision)
                    name = saved.goal if saved else None
            when = at or row["created_at"]
            item = self.results.setdefault(identity,dict(kind=identity[0],id=identity[1],
                status="possible",roles=set(),versions=set(),last_used=when))
            if status=="used":
                item["status"]="used"
            if when>=item["last_used"]:
                item["last_used"]=when
                if name and not self.chat:
                    item["name"]=name[:100]
            item["roles"].update(_roles(row,source,self.field,self.day,columns))
            version = source.get("result_digest")
            if version:
                item["versions"].add(version[:16])

    def _report(self,session,plan):
        # Read the sealed plan as it was published. A later tool call in the same
        # conversation must not retroactively become part of the report.
        for key in plan.get("contexts",()):
            for row,source in self._checked("context",key,session):
                yield row,source,None
        for key in plan.get("filters",()):
            for row,source in self._checked("tool",key,session):
                yield row,source,()
        for key in plan["ids"]:
            if plan["kind"]=="model_analysis" and self.db.evidence.attempt_manifest(self.principal,key):
                rows = self._checked("attempt",key)
                attempt = rows[0][0]["session"]
                owner = admitted_research(self.db,self.principal,key)
                if not owner or owner["attempt_id"]!=attempt:
                    raise Invalid("成果缺少对应的研究")
                for row,source in rows+self._checked("execution",owner["execution_id"],attempt):
                    yield row,source,None
            else:
                columns = plan["columns"].get(key) if plan["kind"]=="evidence" else None
                for row,source in self._checked("tool",key,session):
                    yield row,source,columns

    def collect(self,deliverables):
        keys = set()
        report_keys = set()
        for row in self.db.evidence.uses_by_connection(self.principal,self.cid):
            kind,key = row["kind"],row["object_id"]
            if kind in ("attempt","context","tool"):
                report_keys.add(key)
            # These aliases do not identify a separate business result.
            if kind in ("attempt","context","comparison","backtest_summary"):
                continue
            keys.add((kind,key))
        for kind,key in sorted(keys):
            try:
                rows = self._checked(kind,key)
                self._add(kind,key,[(r,s,None) for r,s in rows])
            except (Invalid,ValueError,KeyError,TypeError):
                self.incomplete = True
        if not report_keys:
            return
        for artifact_id,fingerprint,when in self.db.evidence.deliveries(self.principal):
            if not deliverables:
                self.incomplete = True
                break
            try:
                session,plan,title = deliverables.dependency_plan(self.principal,artifact_id,fingerprint)
                if all(report_keys.isdisjoint(plan.get(k,())) for k in ("ids","filters","contexts")):
                    continue
                # Validate every member before adding any dependency of this report.
                self._add("delivery",artifact_id,list(self._report(session,plan)),title=title,at=when)
            except (Invalid,ValueError,KeyError,TypeError):
                self.incomplete = True

    def result(self,page):
        # Show the business result above its underlying calls, even when the
        # tool happened to be run again after the report was produced.
        items = sorted(self.results.values(),key=lambda r:(r["kind"] in ("delivery","mandate"),
                       r["status"]=="used",r["last_used"],r["kind"],r["id"]),reverse=True)
        used = sum(r["status"]=="used" for r in items)
        start = (page-1)*PAGE_SIZE
        visible = items[start:start+PAGE_SIZE]
        for item in visible:
            item["roles"] = sorted(item["roles"])
            item["version_count"] = len(item["versions"])
            item["versions"] = sorted(item["versions"])[:10]
        return dict(items=visible,page=page,more=start+PAGE_SIZE<len(items),total=len(items),
                    used=used,possible=len(items)-used,incomplete=self.incomplete)


def impact(registry,principal,body,deliverables=None):
    _validate(body)
    registry.connections.get(principal,body["connection_id"])
    lookup = _Lookup(registry,principal,body)
    lookup.collect(deliverables)
    return lookup.result(body.get("page",1))
