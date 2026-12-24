"""Check bounded, official listing facts for an explicitly subscribed mainland security."""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta
from urllib.parse import parse_qs, urlencode, urlsplit

from ..contracts import Invalid, canonical
from ..execution import digest
from .contracts import DataRequest
from .disclosures import SHANGHAI, select_disclosures
from .point_in_time import instant

_ID = re.compile(r"[a-zA-Z0-9._-]{1,100}")
_DETAIL = "https://www.cninfo.com.cn/new/disclosure/detail"
_LIMIT = 60
_LOOKBACK = 30
_GAP = "公告的披露主体、编号、发布时间或原文位置无法核实"


def _identifier(value):
    if not isinstance(value,str) or not _ID.fullmatch(value):
        raise Invalid(_GAP)
    return value


def _link(code,issuer,publication):
    return _DETAIL+"?"+urlencode({"stockCode":code,"orgId":issuer,"announcementId":publication})


def _listing(code,row):
    url = urlsplit(row.get("公告链接") or row.get("url") or "")
    if url.scheme!="https" or url.netloc!="www.cninfo.com.cn" or url.path!="/new/disclosure/detail":
        raise Invalid(_GAP)
    query = parse_qs(url.query,keep_blank_values=True)
    if any(len(query.get(k,()))!=1 for k in ("stockCode","orgId","announcementId")):
        raise Invalid(_GAP)
    issuer = _identifier(query["orgId"][0])
    publication = _identifier(query["announcementId"][0])
    if (query["stockCode"][0]!=code or row.get("orgId",issuer)!=issuer
            or str(row.get("announcementId",publication))!=publication):
        raise Invalid(_GAP)
    raw = row.get("公告时间") or row.get("published_at")
    if not isinstance(raw,str) or not re.match(r"^\d{4}-\d\d-\d\d[ T]\d\d:\d\d",raw):
        raise Invalid(_GAP)
    # This endpoint documents local exchange time. A date alone never establishes an intraday cutoff.
    stamp = datetime.fromisoformat(raw)
    stamp = stamp.astimezone(SHANGHAI) if stamp.tzinfo else stamp.replace(tzinfo=SHANGHAI)
    title = row.get("公告标题") or row.get("title")
    if not isinstance(title,str) or not 0<len(title.strip())<=280:
        raise Invalid(_GAP)
    item = {"announcement_id":publication,"title":title.strip(),"published_at":stamp.isoformat(),
            "url":_link(code,issuer,publication)}
    if row.get("corrects_announcement_id"):
        item["corrects_announcement_id"] = _identifier(row["corrects_announcement_id"])
    return issuer,item


def validate(document, scope):
    data = document.get("values",{})
    if (scope.get("operation")!="announcements" or document.get("scope")!=scope
            or document.get("method")!="cninfo.filings.v1" or document.get("schema_version")!=1
            or document.get("status")!="ok" or document.get("source")!="cninfo"
            or document.get("source_hash")!=digest(data) or not isinstance(data,dict)):
        raise Invalid(_GAP)
    code = scope["entity_id"].rsplit(":",1)[-1]
    items = data.get("items")
    if data.get("code")!=code or not isinstance(items,list) or len(items)>_LIMIT:
        raise Invalid(_GAP)
    seen = set()
    observed = instant(document["observed_at"])
    first = observed.astimezone(SHANGHAI).date()-timedelta(days=_LOOKBACK-1)
    for item in items:
        issuer, normalized = _listing(code,item)
        publication = normalized["announcement_id"]
        at = instant(normalized["published_at"])
        if (issuer!=data["issuer"] or publication in seen or at>observed or at.astimezone(SHANGHAI).date()<first
                or normalized!=item or normalized.get("corrects_announcement_id")==publication):
            raise Invalid(_GAP)
        seen.add(publication)
    if items!=_ordered(items) or document["data_as_of"]!=(items[0]["published_at"] if items else None):
        raise Invalid(_GAP)


def _ordered(items):
    return sorted(items,key=lambda item:(item["published_at"],item["announcement_id"]), reverse=True)


def collect(run, scope, principal):
    code = scope["entity_id"].rsplit(":",1)[-1]
    end = datetime.fromtimestamp(run.gateway.registry._clock(),SHANGHAI).date()
    start = end-timedelta(days=_LOOKBACK-1)
    feed = run.fetch(DataRequest("announcements",code,principal=principal,start_date=start.isoformat(),
                                 end_date=end.isoformat(),allowed_upstreams=("cninfo",)))
    source = feed.provenance
    if (source["upstream"]!="cninfo" or source["adapter_id"] not in ("cninfo","akshare")
            or feed.raw_meta.get("complete") is False):
        raise Invalid("公告来源或分页未经核实")
    _, coverage = select_disclosures(feed.records,code,start.strftime("%Y%m%d"),end.strftime("%Y%m%d"))
    if coverage["rejected_count"] or coverage["matching_count"]>_LIMIT:
        raise Invalid("公告清单不全或超出一次核对上限")
    issuer, distinct = None, {}
    for row in feed.records:
        subject, item = _listing(code,row)
        if (issuer and issuer!=subject) or distinct.setdefault(item["announcement_id"],item)!=item:
            raise Invalid(_GAP)
        issuer = subject
    items = _ordered(distinct.values())
    facts = {"code":code,"issuer":issuer,"items":items}
    doc = {"status":"ok","method":"cninfo.filings.v1","schema_version":1,"scope":scope,"source":"cninfo",
           "observed_at":source["fetched_at"],"data_as_of":items[0]["published_at"] if items else None,
           "values":facts,"source_hash":digest(facts),
           "limitations":["近 30 个自然日的巨潮披露清单。只核对标题、时间和原文位置，未读取公告正文。"]}
    if len(canonical(doc).encode())>95000:
        raise Invalid("公告清单超出可核实范围")
    validate(doc,scope)
    return doc


def comparison(store, target, baseline):
    """The model must receive the checked filing references, not just its previous prose."""
    from ..execution import admitted_research
    ids = baseline.get("evidence_ids",[])
    if len(ids)!=1:
        raise Invalid("原公告基准缺少唯一可核对的清单")
    row = admitted_research(store.repositories,target.principal,ids[0])
    if not row or row["execution_id"]!=baseline["execution_id"]:
        raise Invalid("原公告依据与基准不符")
    document = json.loads(row["document"])
    from .bound_jobs import check_sources
    sources = store.source_gateway.ledger.check(target.principal,"attempt",ids[0],target.actions,
        session=row["attempt_id"],result=document)
    check_sources(target,sources)
    validate(document,target.scope)
    return document


def new_publications(store, target, document):
    """A relay change, reorder, retry or aging out cannot create a new filing."""
    validate(document,target.scope)
    db = store.repositories
    row = db.market.latest_publication(target.principal, target.scope_key)
    current = document["values"]
    if row:
        from .bound_jobs import check_sources
        old = json.loads(row["document"])
        proof = store.source_gateway.ledger.check(target.principal,"source_event",row["event_id"],
            target.actions,session=target.key,result=old)
        check_sources(target,proof)
        if row["version"]!=digest(old.get("values")):
            raise Invalid("公告版本与已采用的清单不符")
    else:
        previous = db.mandates.revision_baseline(target.id, target.revision)
        if not previous or not json.loads(previous[0] or "{}").get("execution_id"):
            return bool(current["items"])
        from .comparisons import read
        baseline,_ = read(store,target,"event_review")
        if not baseline:
            return bool(current["items"])
        old = comparison(store,target,baseline)
    validate(old,target.scope)
    prior = old["values"]
    if prior["issuer"] and current["issuer"] and prior["issuer"]!=current["issuer"]:
        raise Invalid("公告披露主体已有变化，请重新核对")
    boundary = instant(document["observed_at"]).astimezone(SHANGHAI).date()-timedelta(days=_LOOKBACK-1)
    previous = {r["announcement_id"]:r for r in prior["items"]}
    latest = {r["announcement_id"]:r for r in current["items"]}
    for key, record in previous.items():
        if key not in latest and instant(record["published_at"]).astimezone(SHANGHAI).date()>=boundary:
            raise Invalid("此前已核实的公告缺失，不能判为没有新公告")
        if key in latest and record!=latest[key]:
            raise Invalid("同一公告编号内容冲突，需核对更正版本")
    return bool(latest.keys()-previous.keys())
