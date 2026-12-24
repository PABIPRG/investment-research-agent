"""Issuer income statements. Keep report currency, units and line locators on every period."""
from datetime import date, datetime
from math import isfinite
from zoneinfo import ZoneInfo

from ...execution import digest
from ...research_entities.financial_periods import period_window
from ..contracts import ContractMismatchError, DataResponse
from ..disclosures import exchange_suffix
from .listed_http import read as _read

_HK = "RPT_HKF10_FN_INCOME"
_CN = "RPT_DMSK_FN_INCOME"
_ITEMS = {"004001999": ("revenue", "营运收入"), "004025002": ("parent_profit", "股东应占溢利")}
_CURRENCIES = {"CNY": ("人民币", "人民币元"), "HKD": ("港元", "港币"), "USD": ("美元", "美金")}
_STANDARDS = {"大陆会计准则": "中国企业会计准则", "国际会计准则": "国际财务报告会计准则",
              "香港会计准则": "香港财务报告准则", "美国会计准则": "美国会计准则"}


def _day(raw):
    return datetime.fromisoformat(raw).date().isoformat()


def _amount(value):
    if value is not None and (type(value) not in (float, int) or not isfinite(value)):
        raise ContractMismatchError("利润表金额无效")
    return value


def _statement(row, table):
    """Only these specific consolidated, cumulative statement schemas have a known scale."""
    hk = table == _HK
    period = _day(row["REPORT_DATE"])
    if hk:
        start = _day(row["START_DATE"])
        standard = _STANDARDS.get(row.get("ACCOUNT_STANDARD"))
        code = row.get("CURRENCY_CODE")
        currency = code if row.get("CURRENCY") in _CURRENCIES.get(code, ()) else None
        fields = _ITEMS.get(row["STD_ITEM_CODE"])
        if not fields or row["ITEM_NAME"] != fields[1]:
            raise ContractMismatchError("利润表表项与编码不符")
        numbers = {fields[0]: (row["STD_ITEM_CODE"] + " " + fields[1], row["AMOUNT"])}
        currency_source = "CURRENCY_CODE + CURRENCY"
    else:
        if row.get("REPORT_TYPE_CODE") != "001":
            raise ContractMismatchError("当前只读取境内合并利润表")
        start = period[:4] + "-01-01"
        standard = "中国企业会计准则"
        currency = "CNY" if (row.get("CURRENCY_CODE","CNY") == "CNY"
                             and row.get("CURRENCY","人民币") in _CURRENCIES["CNY"]) else None
        numbers = {"revenue": ("TOTAL_OPERATE_INCOME", row.get("TOTAL_OPERATE_INCOME")),
                   "parent_profit": ("PARENT_NETPROFIT", row.get("PARENT_NETPROFIT"))}
        currency_source = "RPT_DMSK_FN_INCOME 境内累计合并利润表（人民币元）"
    if start > period:
        raise ContractMismatchError("利润表期间无效")
    if row.get("UNIT", "元") not in ("元","1",1):
        currency = None
    base = {"code": row["SECURITY_CODE"], "issuer_ref": row.get("ORG_CODE"), "period_start": start,
            "period_end": period, "scope": "合并", "period_basis": "累计",
            "accounting_standard": standard or "unknown", "currency": currency or "unknown",
            "unit": "元" if currency else "unknown", "comparable": bool(currency and standard and row.get("ORG_CODE")),
            "notice_date": _day(row["NOTICE_DATE"]) if row.get("NOTICE_DATE") else None,
            "source_table": table, "source_security": row["SECUCODE"], "currency_basis": currency_source}
    return base, numbers


def _periods(rows, table, symbol, first, end):
    periods = {}
    for row in rows:
        if row.get("SECUCODE") != symbol or row.get("SECURITY_CODE") != symbol.split(".")[0]:
            raise ContractMismatchError("利润表证券代码不符")
        item, fields = _statement(row, table)
        day = item["period_end"]
        if not first <= day <= end:
            raise ContractMismatchError("利润表期间超出请求范围")
        if item["notice_date"] and item["notice_date"] > end:
            continue
        current = periods.setdefault(day, {**item, "basis": {}})
        if any(current[k] != v for k, v in item.items()):
            raise ContractMismatchError("同一报告期的报表口径不一致")
        for key, (locator, value) in fields.items():
            if key in current:
                raise ContractMismatchError("同一表项存在多个版本，请先核对原文")
            current[key] = _amount(value)
            current["basis"][key] = locator
    for item in periods.values():
        item["revision"] = digest(item)
    return {d.replace("-", ""): v for d,v in periods.items()}


def fetch(meta, req):
    suffix = exchange_suffix(req.symbol, req.market)
    hk = suffix == "HK"
    symbol = req.symbol + "." + suffix
    zone = "Asia/Hong_Kong" if hk else "Asia/Shanghai"
    now = datetime.fromtimestamp(req.requested_at, ZoneInfo(zone))
    end = date.fromisoformat(req.end_date) if req.end_date else now.date()
    periods = req.params.get("periods", 8)
    frequency = req.params.get("frequency", "quarterly")
    if (type(periods) is not int or not 1 <= periods <= 20 or frequency not in ("quarterly", "annual")
            or end > now.date() or end.year < 1990):
        raise ContractMismatchError("财报日期、频率或期数无效")
    _, window = period_window([], periods, end.strftime("%Y%m%d"), frequency)
    first = date.fromisoformat(window[-1])
    # The HK financial year can end in a different month. Request that fiscal year too.
    if hk and frequency == "annual":
        first = date(first.year, 1, 1)
    if req.start_date:
        first = max(first, date.fromisoformat(req.start_date))
    table = _HK if hk else _CN
    url = ("https://datacenter.eastmoney.com/securities/api/data/v1/get" if hk
           else "https://datacenter-web.eastmoney.com/api/data/v1/get")
    filters = f"""(SECUCODE="{symbol}")(REPORT_DATE>='{first}')(REPORT_DATE<='{end}')"""
    if hk:
        filters += '(STD_ITEM_CODE in ("004001999","004025002"))'
    params = {"reportName":table, "columns":"ALL", "filter":filters, "pageNumber":1, "pageSize":200,
              "sortColumns":"REPORT_DATE,STD_ITEM_CODE" if hk else "REPORT_DATE", "sortTypes":"-1,1" if hk else "-1"}
    payload = _read(url, params)
    result = payload.get("result") or {}
    rows = result.get("data")
    if (payload.get("success") is not True or not isinstance(rows,list) or result.get("pages") != 1
            or not 0 < len(rows) == result.get("count") <= 200):
        raise ContractMismatchError("合并利润表未返回完整的期间或表项")
    available = _periods(rows, table, symbol, first.isoformat(), end.isoformat())
    year_end = "1231"
    if hk and frequency == "annual":
        ends = {str(row.get("FISCAL_YEAR")).replace("-", "") for row in rows}
        if len(ends) != 1 or not ends <= {"0331","0630","0930","1231"}:
            raise ContractMismatchError("财年末变更或未核实，无法按年度对齐")
        year_end = ends.pop()
    found, missing = period_window(available, periods, end.strftime("%Y%m%d"), frequency, year_end=year_end)
    records = [available[day] for day in found]
    warnings = []
    if any(not r["comparable"] for r in records):
        warnings.append("报表币种、单位、准则或主体依据不完整，保留原始数字，暂停相关计算。")
    if any(not r["notice_date"] for r in records):
        warnings.append("仅能核对报表期间，缺少当时已披露的证明。")
    if missing:
        warnings.append("缺少报告期 " + "、".join(missing) + "，未使用更早期间替补。")
    currencies = {r["currency"] for r in records}
    return DataResponse(meta.provider_id, meta.tier, req.capability, records, symbol=req.symbol,
                        asset_class=req.asset_class, currency=currencies.pop() if len(currencies) == 1 else "unknown",
                        timezone=zone, source_endpoint="eastmoney:" + table, observed_at=now.isoformat(),
                        warnings=warnings, raw_meta={"report_periods":found, "missing_periods":missing,
                                                     "year_end":year_end})
