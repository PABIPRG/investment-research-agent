"""Fixed endpoints for intraday bars and point-in-time strategy membership."""
from __future__ import annotations

from datetime import date
from ..contracts import DataResponse, ProviderUnavailableError
from ..transport import before_http, guarded_worker


def minutes(provider, request):
    from ...market.contracts import security_code
    from ...market.history_window import MINUTE_PERIODS, QFQ_FROM
    from ...strategies.composable import normalize_bars
    code = security_code(request.symbol)
    timeframe = request.params.get("timeframe")
    start, end = request.start_date, request.end_date
    if (timeframe not in MINUTE_PERIODS or request.asset_class != "a_share"
            or not start or not end or date.fromisoformat(start) > date.fromisoformat(end)):
        raise ProviderUnavailableError("分钟行情的证券、周期或日期无效")
    adapter = provider.meta.provider_id
    if (adapter, request.upstream, request.adjustment) == ("baostock", "baostock", "qfq"):
        from ...market.baostock_minute import DEADLINE, MAX_RESPONSE_BYTES, validate_window
        try:
            validate_window(date.fromisoformat(start), date.fromisoformat(end), timeframe)
        except ValueError:
            raise ProviderUnavailableError(
                f"BaoStock 前复权分钟行情支持 5、15、30、60 分钟，自 {QFQ_FROM} 起，每次最多 7 年"
            ) from None
        rows = guarded_worker("baostock_minute", dict(code=code, start=start, end=end, timeframe=timeframe),
                              timeout=DEADLINE,limit=MAX_RESPONSE_BYTES)
        endpoint = f"baostock:stock.zh.a.{timeframe}.qfq"
    elif (adapter, request.upstream, request.adjustment) == ("akshare", "sina", "none"):
        symbol = ("sh" if code.startswith("6") else "sz") + code
        rows = provider._call("stock_zh_a_minute", dict(symbol=symbol,period=MINUTE_PERIODS[timeframe],adjust=""))
        endpoint = "sina:stock_zh_a_minute:"+timeframe
    else:
        raise ProviderUnavailableError("分钟行情来源与复权口径不符")
    rows = normalize_bars(rows,timeframe,start,end)
    return DataResponse(adapter,provider.meta.tier,request.capability,rows,symbol=code,
                        adjustment=request.adjustment,source_endpoint=endpoint)


class _ConceptReader:
    """The name lookup and every content page share one upstream permit."""
    def __init__(self, provider):
        self.provider = provider

    def call_akshare(self, name):
        import pandas as pd
        if name != "stock_board_concept_name_ths":
            raise ProviderUnavailableError("未授权的概念名录")
        return pd.DataFrame(self.provider._call(name,{}))

    def http_get_text(self,url,*,headers,encoding):
        import requests
        with requests.Session() as client:
            client.trust_env = False
            before_http(url)
            with client.get(url,headers=headers,allow_redirects=False,timeout=(4,12),stream=True) as response:
                if response.status_code != 200:
                    raise ProviderUnavailableError("概念页不可用")
                data = bytearray()
                for part in response.iter_content(65536):
                    data.extend(part)
                    if len(data) > 4_000_000:
                        raise ProviderUnavailableError("概念页超出大小限制")
                return data.decode(encoding)


def constituents(provider, request):
    from ...market import sector_membership as sector
    from ...market.theme_snapshot import current_snapshot
    name = request.params.get("name")
    code = request.params.get("index_code") or sector.official_index_for(name)
    day = request.params.get("as_of")
    adapter = provider.meta.provider_id
    def clock():
        return request.requested_at
    if (adapter,request.upstream) == ("directory","cnindex") and code:
        if day:
            result = sector.members_as_of(code,day,clock=clock)
        else:
            result = sector.current_members(code,clock=clock)
    elif (adapter,request.upstream) == ("akshare","ths") and not code:
        result = current_snapshot(_ConceptReader(provider),name,clock)
    else:
        raise ProviderUnavailableError("成分名称和实际来源不一致")
    members = result["members"]
    if not members:
        raise ProviderUnavailableError("没有取得可核实的成分名单")
    metadata = {k:v for k,v in result.items() if k != "members"}
    return DataResponse(adapter,provider.meta.tier,request.capability,members,
                        source_endpoint=request.upstream+(":adjustments" if code and day else ":current"),
                        raw_meta=metadata)
