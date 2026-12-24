"""Unique, current issuer keys for a specific CNINFO disclosure market."""
from datetime import datetime, timezone
import re

from ..contracts import ContractMismatchError, DataResponse
from ..disclosures import exchange_suffix
from .listed_http import read as _read


def fetch(meta, req):
    hk = req.market == "HKEX"
    symbol, issuer = req.symbol, req.params.get("issuer")
    if (req.market not in ("CN", "HKEX") or req.upstream != "cninfo"
            or req.asset_class != ("hk_stock" if hk else "a_share")
            or bool(symbol) == bool(issuer)):
        raise ContractMismatchError("请选择唯一的证券或披露主体")
    if symbol:
        exchange_suffix(symbol, req.market)
    table = "hke" if hk else "szse"
    url = f"https://www.cninfo.com.cn/new/data/{table}_stock.json"
    # The fixed public list needs no search term, name, holdings or other user data.
    rows = _read(url)["stockList"]
    category = "港股" if hk else "A股"
    entries = [r for r in rows if r.get("category") == category]
    hits = [r for r in entries if (r.get("code") == symbol if symbol else r.get("orgId") == issuer)]
    if not hits:
        records = []
    else:
        row = hits[0]
        org, code = row["orgId"], row["code"]
        if (not isinstance(org,str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,48}",org) or not row.get("zwjc")
                or len([r for r in entries if r.get("orgId")==org or r.get("code")==code]) != 1):
            raise ContractMismatchError("同一市场的披露主体或证券代码不唯一")
        exchange = {"SH":"SSE","SZ":"SZSE","HK":"HKEX"}[exchange_suffix(code,req.market)]
        records = [{"code":code, "name":row["zwjc"], "exchange":exchange, "issuer":org, "url":url,
                    "checked_at":req.requested_at, "expires_at":req.requested_at+3600}]
    return DataResponse(meta.provider_id,meta.tier,req.capability,records,symbol=symbol,
                        asset_class=req.asset_class,source_endpoint="cninfo:"+table+"_stock",
                        observed_at=datetime.fromtimestamp(req.requested_at,timezone.utc).isoformat())


def domestic_listing(code):
    """Look up one verified A-share code on its exchange. Never fetch the other exchange first."""
    from bs4 import BeautifulSoup

    if exchange_suffix(code,"CN") == "SH":
        result = _read("https://query.sse.com.cn/sseQuery/commonQuery.do",
                       {"sqlId":"COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L","STOCK_CODE":code,
                        "STOCK_TYPE":"8" if code.startswith(("688","689")) else "1", "type":"inParams",
                        "REG_PROVINCE":"", "CSRC_CODE":"", "COMPANY_STATUS":"2,4,5,7,8",
                        "isPagination":"true","pageHelp.cacheSize":1,"pageHelp.beginPage":1,
                        "pageHelp.pageSize":10,"pageHelp.pageNo":1,"pageHelp.endPage":1},
                       headers={"Referer":"https://www.sse.com.cn/assortment/stock/list/share/"}, timeout=(7,10))
        row, = result["result"]
        if row["A_STOCK_CODE"] != code or row.get("DELIST_DATE") not in ("-",None,""):
            raise ContractMismatchError("沪市证券不符或已退市")
        return {"exchange":"SSE","name":row["COMPANY_ABBR"],"code":code}
    data = _read("https://www.szse.cn/api/report/ShowReport/data",
                 {"SHOWTYPE":"JSON","CATALOGID":"1110","TABKEY":"tab1","txtDMorJC":code},
                 headers={"Referer":"https://www.szse.cn/market/product/stock/list/index.html"}, timeout=(8,12))
    table, = [part for part in data if part.get("metadata",{}).get("name")=="A股列表"]
    row, = table["data"]
    if row["agdm"] != code or str(table["metadata"]["recordcount"])!="1" or not row.get("agssrq"):
        raise ContractMismatchError("深市证券待核实")
    return {"exchange":"SZSE", "name":BeautifulSoup(row["agjc"],"html.parser").get_text(strip=True),"code":code}
