"""Use a proved public version at the cutoff. Only the local ledger attests first observation."""
from __future__ import annotations

from datetime import datetime, timezone

from ..execution import digest
from .contracts import ProviderUnavailableError


def instant(value):
    if not isinstance(value,str) or len(value)>48:
        raise ValueError("时间无效")
    t = datetime.fromisoformat(value)
    if t.tzinfo is None:
        raise ValueError("回放时点缺少时区")
    return t.astimezone(timezone.utc)


def validate_cutoff(request):
    try:
        if request.as_of:
            instant(request.as_of)
        if type(request.strict_observation) is not bool or (request.strict_observation and
                (not request.as_of or "evidence" not in request.actions)):
            raise ValueError()
    except (TypeError,ValueError,OverflowError):
        raise ProviderUnavailableError("回放需要带时区的截止时点和相应观测依据",
                                       code="INVALID_WINDOW",retryable=False) from None


def _series(req, row, index):
    # Unknown identifiers must never collapse two independent facts.
    key = row.get("record_id") or row.get("announcement_id") or row.get("announcementId")
    if req.capability in ("daily_ohlcv","index_daily"):
        key = row.get("date") or row.get("trade_date")
    if not key and req.capability=="financial_summary":
        key = row.get("period")
    return digest([key or ["row",index],row.get("code",req.symbol),row.get("metric"),row.get("basis"),
                   row.get("unit"),row.get("currency"),row.get("period_type")])


def select(response, req):
    from .windows import Rejected
    cutoff = instant(req.as_of)
    eligible = {}
    try:
        for index, row in enumerate(response.records):
            available = instant(row.get("available_at"))
            for key in ("source_published_at","published_at"):
                if row.get(key) is not None and instant(row[key])>available:
                    raise ValueError()
            if available > cutoff:
                continue
            key = _series(req,row,index)
            record = {k:v for k,v in row.items() if k not in ("first_observed_at","fetched_at","observed_at")}
            previous = eligible.get(key)
            if previous and previous[0]==available and previous[1]!=record:
                raise ValueError()
            if not previous or available>previous[0]:
                eligible[key] = available,record
    except (TypeError,ValueError,OverflowError):
        raise Rejected("incomplete","无法核实当时可见的版本和发布时间") from None
    if not eligible:
        raise Rejected("incomplete","缺少截止时点前可知的版本")
    response.records = [value for _,value in eligible.values()]
    # A supplier summary could include the correction we just excluded.
    response.raw_meta = {k:value for k,value in response.raw_meta.items()
                         if k in ("complete","session_complete") and type(value) is bool}


def observe(db, req, source, records):
    """Store only a version fingerprint and local time, never reusable supplier values."""
    from .windows import Rejected
    if "evidence" not in req.actions:
        return
    context = [source[k] for k in ("epoch","profile","adapter_id","upstream","endpoint","market","capability",
                                   "asset_class","adjustment")]
    versions = []
    for row in records:
        if "available_at" not in row:
            if req.as_of:
                raise Rejected("incomplete","缺少当时可见的版本依据")
            continue
        try:
            instant(row["available_at"])
        except (ValueError,OverflowError):
            if req.as_of:
                raise Rejected("incomplete","版本时间无法核实") from None
            continue
        key = digest([context,req.symbol,{k:v for k,v in row.items() if k not in
                                          ("first_observed_at","observed_at","fetched_at")}])
        identity = (req.principal,source["connection_id"],key)
        prior = db.evidence.first_seen(*identity)
        if req.strict_observation and (not prior or instant(prior[0])>instant(req.as_of)):
            raise Rejected("incomplete","没有当时已在本机观测到该版本的依据")
        first = prior[0] if prior else source["fetched_at"]
        versions.append({"version_key":key,"available_at":row["available_at"],"first_observed_at":first})
    if versions:
        db.evidence.observe(
            ((req.principal,source["connection_id"],v["version_key"],v["first_observed_at"]) for v in versions),
        )
        source["versions"] = versions
