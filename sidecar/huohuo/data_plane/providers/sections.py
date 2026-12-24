"""Use the existing single-supplier readers. Cross-supplier fallback belongs to the gateway."""
from datetime import datetime, timezone

from ..contracts import DataResponse, ProviderUnavailableError


def section(meta, request):
    from ...market import news,quotes,scan
    up = request.upstream
    extra = {}
    if request.capability == "market_scan":
        data = scan.fetch_scan(request.params,upstream=up)
        if data["status"] == "unavailable":
            raise ProviderUnavailableError("排行来源不可用")
        records, endpoint = data["data"]["items"], "scan"
        extra["envelope"] = data
    elif request.capability == "news":
        limit = request.params.get("limit",10)
        if request.symbol and up == "eastmoney":
            records,endpoint = news.directed(request.symbol,limit),"stock_news"
        elif not request.symbol and up in ("cls","sina"):
            records,endpoint = getattr(news,up)(limit),"news"
        else:
            raise ProviderUnavailableError("该上游不提供对应资讯")
    elif request.capability == "quote_snapshot" and up == "eastmoney":
        records = quotes.eastmoney(request.params["codes"],indices=request.asset_class=="index")
        endpoint = "quotes"
    else:
        raise ProviderUnavailableError("未约定的上游")
    return DataResponse(meta.provider_id,meta.tier,request.capability,records,
                        symbol=request.symbol,asset_class=request.asset_class,
                        source_endpoint=up+":"+endpoint,observed_at=datetime.now(timezone.utc).isoformat(),
                        raw_meta=extra)
