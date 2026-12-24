# -*- coding: utf-8 -*-
"""个股、公司、事件类工具。"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from ...errors import SourceUnavailable
from ..context import ToolUnavailable, records_from_frame
from ..contracts import ToolCall
from ..helpers import (
    date_window,
    empty,
    entity_code,
    entity_name,
    first_entity,
    lookup_entity_by_code,
    lookup_entity_by_name,
    ok,
    param_code,
    param_name,
    parse_record_date,
    resolve_target,
    series_summary,
    staleness_warning,
    unavailable,
)
from ..mappings import exchange_prefix, security_symbol
from ..trading_calendar import CalendarUnavailable, recent_trading_days
from . import listed_equity


def _iso_date(raw: str) -> str:
    """把 YYYYMMDD 规范为 YYYY-MM-DD；已含连字符则原样返回。"""
    text = str(raw or "").strip()
    if not text or "-" in text:
        return text
    if len(text) == 8 and text.isdigit():
        return f"{text[:4]}-{text[4:6]}-{text[6:]}"
    return text


def _data_plane_fetch(call: ToolCall, **kwargs) -> Any:
    """统一数据平面取数入口；未注入 gateway/principal 时返回 None，保持原 akshare 路径。"""
    gateway = getattr(call.ctx, "data_plane_gateway", None)
    principal = getattr(call.ctx, "data_plane_principal", None)
    if gateway is None or principal is None:
        return None
    from ....data_plane.contracts import (
        DataPlaneError,
        DataRequest,
        ProviderUnavailableError,
    )
    try:
        return gateway.fetch(DataRequest(principal=principal, **kwargs))
    except (DataPlaneError, ProviderUnavailableError) as exc:
        # 网关失败必须如实上抛，绝不折叠为空结果。
        raise ToolUnavailable(str(exc)) from exc


def research_batch(call: ToolCall):
    from .batch import execute
    return execute(call)


def quote_history(call: ToolCall):
    code, name, _entity = resolve_target(call, "ENTITY_01_01")
    if listed_equity.market_of(_entity) != "CN":
        return listed_equity.prices(call,_entity)
    symbol = security_symbol(code or "")
    if not symbol:
        return empty(call, reason=f"缺少可识别的 6 位 A 股代码：{code}", source="akshare")

    start, end = date_window(call, default_days=365)
    adjust = str(call.params.get("adjust") or "qfq")
    adj = adjust if adjust in ("none", "qfq", "hfq") else "qfq"
    res = _data_plane_fetch(
        call,
        capability="daily_ohlcv",
        symbol=code,
        asset_class="a_share",
        start_date=_iso_date(start),
        end_date=_iso_date(end),
        adjustment=adj,
    )
    if res is not None:
        records = []
        for row in res.records:
            item = dict(row)
            if item.get("date") is None and item.get("trade_date") is not None:
                item["date"] = item["trade_date"]
            records.append(item)
        _sort_records(records, ("date", "trade_date"))
        records = records[: int(call.params.get("limit") or 500)]
        if not records:
            return empty(
                call,
                reason=f"{code} 在 {start}~{end} 没有行情记录。",
                source=f"data_plane.{res.provider_id}",
            )
        stale = staleness_warning(call, records)
        return ok(
            call,
            records=records,
            data={
                "code": code,
                "name": name,
                "start_date": start,
                "end_date": end,
                "adjust": adj,
                "summary": series_summary(records),
                "provider_id": res.provider_id,
                "cache_hit": bool(res.cache_hit),
            },
            source=f"data_plane.{res.provider_id}",
            warnings=[*(res.warnings or ()), *([stale] if stale else [])],
        )

    warnings: list[str] = []
    source = "akshare.stock_zh_a_daily"
    try:
        frame = call.ctx.call_akshare(
            "stock_zh_a_daily",
            symbol=symbol,
            start_date=start,
            end_date=end,
            adjust=adjust,
        )
    except ToolUnavailable as first_error:
        warnings.append(f"新浪日线不可用，尝试东方财富：{first_error}")
        source = "akshare.stock_zh_a_hist"
        frame = call.ctx.call_akshare(
            "stock_zh_a_hist",
            symbol=code,
            period="daily",
            start_date=start,
            end_date=end,
            adjust=adjust,
        )
    records = records_from_frame(frame, limit=int(call.params.get("limit") or 500))
    if not records:
        return empty(call, reason=f"{code} 在 {start}~{end} 没有行情记录。", source=source)
    stale = staleness_warning(call, records)
    if stale:
        warnings.append(stale)
    return ok(
        call,
        records=records,
        data={
            "code": code,
            "name": name,
            "start_date": start,
            "end_date": end,
            "adjust": adjust,
            "summary": series_summary(records),
        },
        source=source,
        warnings=warnings,
    )


def financials_lookup(call: ToolCall):
    from ...issuer_links import eligible_call

    code, _name, _entity = resolve_target(call, "ENTITY_01_01", "ENTITY_02_01")
    if eligible_call(call):
        from .issuer import review
        primary = primary_income(call,_entity,code)
        if "issuer_review" in primary.data:
            return primary
        return review(call,primary,"financial_summary")
    if listed_equity.market_of(_entity) != "CN":
        return listed_equity.income(call,_entity)
    return _mainland_income(call,code)


def primary_income(call,entity,code):
    try:
        return listed_equity.income(call,entity)
    except ToolUnavailable:
        if listed_equity.market_of(entity) != "CN":
            raise
        # Reuse the original domestic path under its own scope checks.
        primary = _mainland_income(call,code)
        primary.warnings.append("未取得可供两地对照的利润表，保留境内财务摘要。")
        primary.data["issuer_review"] = {"status":"unavailable"}
        return primary


def _mainland_income(call,code):
    from ...financial_periods import select_financial_records

    if not code:
        return empty(call, reason="缺少公司或证券代码。", source="akshare.stock_financial_abstract")
    keep = call.params.get("periods", 8)
    as_of = call.params.get("as_of") or call.ctx.today().isoformat()
    frequency = call.params.get("frequency", "quarterly")
    res = _data_plane_fetch(
        call, capability="financial_summary", symbol=code, asset_class="a_share",
        params={"periods": keep}, end_date=as_of,
    )
    if res is not None:
        provider, records = res.provider_id, res.records
        source, warnings = f"data_plane.{provider}", list(res.warnings)
        if res.symbol != code:
            return unavailable(call, "财务响应与所选证券不符。", source=source)
    else:
        provider, source, warnings = "akshare", "akshare.stock_financial_abstract", []
        frame = call.ctx.call_akshare("stock_financial_abstract", symbol=code)
        records = records_from_frame(frame, latest_first=False)
    try:
        page, info = select_financial_records(
            records, periods=keep, code=code, provider_id=provider, as_of=as_of.replace("-", ""),
            frequency=frequency, cursor=call.params.get("cursor"),
        )
    except ValueError as error:
        return unavailable(call, str(error), source=source)
    if info["missing_periods"]:
        warnings.append("缺少报告期 " + "、".join(info["missing_periods"]) + "，未用更早数据替补。")
    if info["next_cursor"]:
        warnings.append("指标尚未取全，请用相同证券、期数、截至日、频率和 next_cursor 续查。")
    warnings.append("缺少披露日的指标只能核对报告期，不能证明当时已披露。")
    continuation = ({"periods":keep, "frequency":frequency, "as_of":as_of, "cursor":info["next_cursor"]}
                    if info["next_cursor"] else None)
    data = {"code": code, "provider_id": provider, "periods": keep, **info, "as_of":as_of, "next_query":continuation,
            "unit_note": "经统一数据平面返回，保留来源原始口径。" if res is not None else "原始值未做单位换算，按 akshare 摘要口径返回。"}
    if not page:
        return empty(call, reason=f"{code} 在所选期间没有可用的财务摘要。", source=source, data=data)
    return ok(call, records=page, data=data, source=source, warnings=warnings)


def disclosure_list(call: ToolCall, code: str, *, default_days: int):
    from ...issuer_links import eligible_call
    primary = single_disclosure(call,code,default_days=default_days)
    if eligible_call(call):
        from .issuer import review
        return review(call,primary,"announcements",default_days=default_days)
    return primary


def single_disclosure(call: ToolCall, code: str, *, default_days: int):
    from ....data_plane.disclosures import FUNCTION, disclosure_window, select_disclosures

    entity = first_entity(call)
    market = listed_equity.market_of(entity)
    selected_code, code = code, listed_equity.disclosure_code(entity,code)
    if market != "CN" and not getattr(call.ctx, "data_plane_gateway", None):
        raise ToolUnavailable("请核实该市场的公告来源。")

    keyword = str(call.params.get("keyword") or "").strip()
    limit = min(200, max(1, int(call.params.get("limit") or 50)))
    start, end = disclosure_window(call.params.get("start_date"), call.params.get("end_date"),
                                   days=call.params.get("days", default_days), today=call.ctx.today())
    res = _data_plane_fetch(
        call, capability="announcements", symbol=code, market=market,
        asset_class="hk_stock" if market=="HKEX" else "a_share",
        start_date=_iso_date(start), end_date=_iso_date(end),
        params={"limit": limit, **({"keyword":keyword} if keyword else {})},
    )
    if res is not None:
        provider, records = res.provider_id, res.records
        source, warnings = f"data_plane.{provider}", list(res.warnings)
        if res.symbol != code or res.raw_meta.get("complete") is False:
            return unavailable(call, "公告主体不符或分页未完成。", source=source)
        complete = res.raw_meta.get("complete", provider in ("cninfo", "akshare"))
    else:
        provider, source, warnings = "cninfo", f"akshare.{FUNCTION}", []
        frame = call.ctx.call_akshare(FUNCTION, symbol=code, market="沪深京", start_date=start, end_date=end,
                                     **({"keyword":keyword} if keyword else {}))
        if frame is None:
            return unavailable(call, "公告来源未返回可核对的清单。", source=source)
        records, complete = records_from_frame(frame, latest_first=False), True
    try:
        selected, info = select_disclosures(records, code, start, end, keyword=keyword, limit=limit)
    except ValueError as error:
        return unavailable(call, str(error), source=source)
    data = {"code":selected_code, "stock_code":selected_code, "disclosure_code":code,
            "name":entity_name(entity) if entity else param_name(call), "provider_id":provider,
            "start_date":start, "end_date":end, "keyword":keyword or None,
            "timezone":"Asia/Hong_Kong" if market=="HKEX" else "Asia/Shanghai",
            "market":"沪深京" if market=="CN" else market, "complete":complete and not info["rejected_count"], **info}
    if not selected:
        if not data["complete"]:
            return unavailable(call, "无法核实公告区间是否已查询完整。", source=source)
        return empty(call, reason=f"{code} 在 {start} 至 {end} 没有匹配公告。", source=source, data=data)
    if info["rejected_count"]:
        warnings.append(f"已剔除 {info['rejected_count']} 条时间、证券或关键字段不合格的记录。")
    if not complete:
        warnings.append("来源未证明区间完整，仅展示已核对记录。")
    if info["truncated"]:
        warnings.append(f"共匹配 {info['matching_count']} 条，本次仅返回最新 {limit} 条。")
    warnings.append("公告来自统一数据平面公告列表，正文未抓取。" if res is not None else "仅提供公告清单和原文链接，未读取正文。")
    return ok(call, records=selected, data=data, source=source, warnings=warnings)


def announcement_search(call: ToolCall):
    code = param_code(call)
    if not code and param_name(call):
        code = entity_code(lookup_entity_by_name(call, param_name(call), "ENTITY_01_01", "ENTITY_02_01"))
    if not code:
        return empty(call, reason="公告检索需要可识别的公司代码。", source="cninfo")
    return disclosure_list(call, code, default_days=365)


def _profile_row(call: ToolCall, code: str) -> dict[str, Any] | None:
    response = _data_plane_fetch(call, capability="company_profile", symbol=code)
    if response is not None:
        return response.records[0] if response.records else None
    frame = call.ctx.call_akshare("stock_profile_cninfo", symbol=code)
    if frame is None or not len(frame):
        return None
    return records_from_frame(frame, latest_first=False, limit=1)[0]


def company_profile(call: ToolCall):
    code, _name, _entity = resolve_target(call, "ENTITY_02_01", "ENTITY_01_01")
    if not code:
        return empty(call, reason="缺少公司代码。", source="akshare.stock_profile_cninfo")
    row = _profile_row(call, code)
    if row is None:
        return empty(call, reason=f"{code} 没有公司资料。", source="akshare.stock_profile_cninfo")

    warnings: list[str] = []
    business: dict[str, Any] = {}
    try:
        zyjs = call.ctx.call_akshare("stock_zyjs_ths", symbol=code)
        if zyjs is not None and len(zyjs):
            business = records_from_frame(zyjs, latest_first=False, limit=1)[0]
    except SourceUnavailable as exc:
        warnings.append(f"主营业务接口不可用：{exc}")

    normalized = {
        target: row.get(source)
        for source, target in _PROFILE_KEYS.items()
        if source in row
    }
    return ok(
        call,
        records=[row],
        data={
            "code": code,
            "profile": normalized,
            "business": business,
            "raw_fields": list(row.keys()),
        },
        source="akshare.stock_profile_cninfo",
        warnings=warnings,
    )


def _local_relations(call: ToolCall, entity_id: str) -> list[dict[str, Any]]:
    items = []
    for relation in call.ctx.relations(entity_id):
        items.append(
            {
                "subject_entity_id": entity_id,
                "target_entity_id": relation.target_entity_id,
                "relation_type": relation.relation_type,
                "source": relation.source,
            }
        )
    return items


def company_relationship_lookup(call: ToolCall):
    entity = first_entity(call, "ENTITY_02_01", "ENTITY_02_02", "ENTITY_02_03", "ENTITY_03_03")
    code = entity_code(entity) or param_code(call)
    entity_id = entity.entity_id if entity is not None else None
    if entity_id is None and code:
        found = lookup_entity_by_code(call, code)
        entity_id = found.entity_id if found else None

    records: list[dict[str, Any]] = []
    warnings: list[str] = []
    if entity_id:
        records.extend(_local_relations(call, entity_id))

    external = None
    if code:
        try:
            external = call.ctx.http_get(
                f"{call.ctx.industry_chain_url}/graph/entity/{code}"
            )
        except ToolUnavailable as exc:
            warnings.append(f"产业链服务不可用，仅返回本地关系：{exc}")

    if not records and external is None:
        if code:
            reason = "实体库没有关系记录，且产业链服务不可用，无法查询公司关系。"
        else:
            reason = (
                "实体库没有关系记录；该实体也没有可映射的证券代码，"
                "无法向产业链服务发起查询。"
            )
        return unavailable(
            call,
            reason,
            source="research_entities.repository + industry-chain",
        )
    return ok(
        call,
        records=records,
        data={
            "entity_id": entity_id,
            "code": code,
            "local_relation_count": len(records),
            "industry_chain": external,
        },
        source="research_entities.repository + industry-chain",
        warnings=warnings,
    )


def company_governance_lookup(call: ToolCall):
    code, _name, _entity = resolve_target(call, "ENTITY_02_01", "ENTITY_02_03")
    if not code:
        return empty(call, reason="缺少公司代码。", source="akshare.stock_profile_cninfo")
    row = _profile_row(call, code)
    if row is None:
        return empty(call, reason=f"{code} 没有公司治理资料。", source="akshare.stock_profile_cninfo")
    governance = {
        "legal_representative": row.get("法人代表"),
        "registered_capital": row.get("注册资金"),
        "founded_date": row.get("成立日期"),
        "listed_date": row.get("上市日期"),
        "registered_address": row.get("注册地址"),
        "company_intro": row.get("机构简介"),
    }
    return ok(
        call,
        records=[governance],
        data={"code": code, "governance": governance},
        source="akshare.stock_profile_cninfo",
        warnings=[
            "当前来源只提供法人代表等工商信息，不含完整董监高名单与持股变动。"
        ],
    )


def capital_flow_lookup(call: ToolCall):
    code, _name, _entity = resolve_target(call, "ENTITY_01_01")
    exchange = exchange_prefix(code or "")
    if not code or exchange not in ("sh", "sz"):
        return empty(
            call,
            reason=f"个股资金流当前只覆盖沪深 A 股，不支持代码 {code}。",
            source="akshare.stock_individual_fund_flow",
        )
    # 原先的同花顺“即时”快照要翻 100 多页，单次调用超过 90 秒；改用东财按代码取近 20 个交易日。
    try:
        frame = call.ctx.call_akshare(
            "stock_individual_fund_flow", stock=code, market=exchange, timeout=30
        )
    except ToolUnavailable as exc:
        return unavailable(
            call,
            f"个股资金流数据不可用：{exc}",
            source="akshare.stock_individual_fund_flow",
        )
    records = records_from_frame(frame, limit=20)
    if not records:
        return empty(
            call,
            reason=f"{code} 没有返回资金流记录。",
            source="akshare.stock_individual_fund_flow",
        )
    return ok(
        call,
        records=records,
        data={"code": code, "days": len(records)},
        source="akshare.stock_individual_fund_flow",
        warnings=[
            "东方财富按交易日统计的个股资金流，金额单位为元；主力=超大单+大单。",
            "最新一条通常为上一交易日收盘数据，盘中不保证当日实时；分类按单笔成交金额推算，不等同真实资金性质。",
        ],
    )


def _margin_frame(call: ToolCall, exchange: str, day: str) -> Any:
    if exchange == "sh":
        return call.ctx.call_akshare("stock_margin_detail_sse", date=day, timeout=20)
    return call.ctx.call_akshare("stock_margin_detail_szse", date=day, timeout=20)


def margin_balance_lookup(call: ToolCall):
    code, _name, _entity = resolve_target(call, "ENTITY_01_01")
    exchange = exchange_prefix(code or "")
    if not code or exchange not in ("sh", "sz"):
        return unavailable(
            call,
            f"两融明细当前只覆盖沪深市场，不支持代码 {code}。",
            source="akshare.stock_margin_detail_*",
        )

    days = int(call.params.get("days") or 10)
    try:
        trading_days = recent_trading_days(call.ctx, days)
    except CalendarUnavailable as exc:
        return unavailable(
            call,
            f"交易日历不可用，无法查询两融明细：{exc}",
            source="market.calendar",
        )
    for day in trading_days:
        day_text = day.strftime("%Y%m%d")
        try:
            frame = _margin_frame(call, exchange, day_text)
        except SourceUnavailable:
            continue
        if frame is None or not len(frame):
            continue
        # 上交所列名是“标的证券代码”，深交所是“证券代码”。
        code_key = next(
            (key for key in ("标的证券代码", "证券代码") if key in frame.columns), None
        )
        if code_key is None:
            continue
        found = frame[frame[code_key].astype(str).str.zfill(6) == code]
        if len(found):
            records = records_from_frame(found, latest_first=False, limit=1)
            return ok(
                call,
                records=records,
                data={"code": code, "date": day_text},
                source=f"akshare.stock_margin_detail_{'sse' if exchange == 'sh' else 'szse'}",
            )
    return empty(
        call,
        reason=f"最近 {days} 个自然日没有 {code} 的两融明细（可能非交易日或未覆盖）。",
        source="akshare.stock_margin_detail_*",
    )


def dragon_tiger_lookup(call: ToolCall):
    code, _name, _entity = resolve_target(call, "ENTITY_01_01")
    if not code:
        return empty(call, reason="缺少证券代码。", source="akshare.stock_lhb_detail_em")
    start, end = date_window(call, default_days=30)
    frame = call.ctx.call_akshare(
        "stock_lhb_detail_em", start_date=start, end_date=end
    )
    if frame is None or not len(frame) or "代码" not in frame.columns:
        return empty(call, reason="龙虎榜接口返回空。", source="akshare.stock_lhb_detail_em")
    found = frame[frame["代码"].astype(str).str.zfill(6) == code]
    if not len(found):
        return empty(
            call,
            reason=f"{start}~{end} 期间 {code} 没有上榜记录。",
            source="akshare.stock_lhb_detail_em",
        )
    return ok(
        call,
        records=records_from_frame(found, limit=int(call.params.get("limit") or 50)),
        data={"code": code, "start_date": start, "end_date": end},
        source="akshare.stock_lhb_detail_em",
    )


def _payload_items(payload: Any) -> list[dict[str, Any]]:
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    if isinstance(payload, dict):
        for key in ("items", "records", "list", "data", "news"):
            value = payload.get(key)
            if isinstance(value, list):
                return [item for item in value if isinstance(item, dict)]
        return [payload]
    return []


def event_timeline_lookup(call: ToolCall):
    entity = first_entity(call)
    code = entity_code(entity) or param_code(call)
    keyword = param_name(call)
    limit = int(call.params.get("limit") or 20)
    warnings: list[str] = []

    if code:
        try:
            payload = call.ctx.http_get(
                f"{call.ctx.market_watch_url}/news/stock",
                {"code": code, "limit": max(5, min(20, limit))},
            )
            items = _payload_items(payload)
            if items:
                return ok(
                    call,
                    records=items[:limit],
                    data={"code": code, "source_service": "market-watch"},
                    source="market-watch:/news/stock",
                )
        except ToolUnavailable as exc:
            warnings.append(f"盯盘服务不可用，改用公开新闻：{exc}")

        # stock_news_em 依赖的东财搜索接口已改返回社交账号结果；改用同日新闻源。
        from ....market.news import fetch_news

        response = _data_plane_fetch(call, capability="news", symbol=code,
                                     params={"normalized": True, "limit": max(5, limit)})
        payload = ({"status":"ok","data":{"items":response.records},"source":response.source_endpoint}
                   if response is not None else fetch_news({"code": code, "limit": max(5, limit)}))
        records = [
            {
                "标题": news.get("title"),
                "内容": news.get("content"),
                "发布时间": news.get("published_at"),
                "链接": news.get("url"),
                "来源": news.get("source"),
            }
            for news in (payload.get("data") or {}).get("items") or []
            if news.get("title")
        ]
        warnings.extend(payload.get("warnings") or [])
        if records:
            return ok(
                call,
                records=records[:limit],
                data={"code": code, "fallback": "public-news"},
                source=payload.get("source") or "public-news",
                warnings=warnings,
            )
        if payload.get("status") == "unavailable":
            return unavailable(
                call,
                "公开新闻源暂不可用，未能检索近期事件。",
                source=payload.get("source") or "public-news",
            )
        return empty(
            call,
            reason=f"没有检索到 {code} 的近期事件/新闻。",
            source="market-watch + public-news",
        )

    try:
        payload = call.ctx.http_get(
            f"{call.ctx.market_watch_url}/news/events",
            {"limit": max(5, min(100, limit * 3))},
        )
        items = _payload_items(payload)
        if keyword:
            items = [
                item
                for item in items
                if keyword in str(item.get("title", ""))
                or keyword in str(item.get("summary", ""))
                or keyword in str(item.get("content", ""))
            ]
        if items:
            return ok(
                call,
                records=items[:limit],
                data={"keyword": keyword, "source_service": "market-watch"},
                source="market-watch:/news/events",
            )
        warnings.append(f"盯盘服务事件流中没有匹配 {keyword or '条件'} 的记录。")
    except ToolUnavailable as exc:
        warnings.append(f"盯盘服务不可用：{exc}")

    # 没有证券代码时，用公开新闻按关键词兜底，避免趋势/政策类实体无工具可用。
    if keyword:
        from .macro import _news_search

        days = int(call.params.get("days") or 7)
        records, sources = _news_search(call, keyword, days=days)
        if records:
            return ok(
                call,
                records=records[:limit],
                data={"keyword": keyword, "searched_sources": sources},
                source=" + ".join(sources),
                warnings=warnings
                + ["事件流不可用，已退回新闻文本关键词检索，不是结构化事件库。"],
            )
        warnings.append(f"公开新闻最近 {days} 天也没有匹配“{keyword}”的记录。")

    return empty(
        call,
        reason="未提供证券代码，盯盘服务与公开新闻检索均没有返回匹配事件。",
        data={"searched_sources": ["market-watch:/news/events", "akshare.news_cctv"]},
        source="market-watch:/news/events + akshare.news_cctv",
    )


# ── 股东与公司行动 ────────────────────────────────────────────────


def _sort_records(records: list[dict[str, Any]], keys: tuple[str, ...], *, reverse: bool = True) -> None:
    def sort_key(record: dict[str, Any]) -> date:
        for key in keys:
            if key in record:
                day = parse_record_date(record.get(key))
                if day is not None:
                    return day
        return date.min

    records.sort(key=sort_key, reverse=reverse)


def shareholder_count_lookup(call: ToolCall):
    code, name, _entity = resolve_target(call, "ENTITY_01_01", "ENTITY_02_01")
    if not code:
        return empty(call, reason="缺少公司/证券代码。", source="akshare.stock_zh_a_gdhs_detail_em")
    frame = call.ctx.call_akshare("stock_zh_a_gdhs_detail_em", symbol=code)
    records = records_from_frame(frame, latest_first=False)
    if not records:
        return empty(
            call,
            reason=f"{code} 没有股东户数明细。",
            source="akshare.stock_zh_a_gdhs_detail_em",
        )
    _sort_records(records, ("股东户数统计截止日", "截止日期"))
    limit = max(1, min(int(call.params.get("limit") or 12), 60))
    records = records[:limit]
    latest = records[0]
    return ok(
        call,
        records=records,
        data={
            "code": code,
            "name": name,
            "latest_date": latest.get("股东户数统计截止日"),
            "latest_holders": latest.get("股东户数-本次"),
            "latest_change_pct": latest.get("股东户数-增减比例"),
        },
        source="akshare.stock_zh_a_gdhs_detail_em",
        warnings=[
            "股东户数为交易所披露口径，统计截止日与公告日可能不同；"
            "户数变化受股本变动影响，不能单独作为筹码集中度结论。"
        ],
    )


def dividend_history_lookup(call: ToolCall):
    code, name, _entity = resolve_target(call, "ENTITY_01_01", "ENTITY_02_01")
    if not code:
        return empty(call, reason="缺少公司/证券代码。", source="akshare.stock_fhps_detail_em")
    frame = call.ctx.call_akshare("stock_fhps_detail_em", symbol=code)
    records = records_from_frame(frame, latest_first=False)
    if not records:
        return empty(
            call,
            reason=f"{code} 没有分红送配记录。",
            source="akshare.stock_fhps_detail_em",
        )
    _sort_records(records, ("报告期", "除权除息日"))
    limit = max(1, min(int(call.params.get("limit") or 12), 60))
    records = records[:limit]
    return ok(
        call,
        records=records,
        data={
            "code": code,
            "name": name,
            "latest_period": records[0].get("报告期"),
            "returned": len(records),
        },
        source="akshare.stock_fhps_detail_em",
        warnings=[
            "分红送配数据按报告期披露，金额与股本口径以原始公告为准；未做复权调整。"
        ],
    )


def restricted_release_lookup(call: ToolCall):
    code, name, _entity = resolve_target(call, "ENTITY_01_01", "ENTITY_02_01")
    if not code:
        return empty(call, reason="缺少公司/证券代码。", source="akshare.stock_restricted_release_detail_em")
    days = max(30, min(int(call.params.get("days") or 180), 730))
    start, end = date_window(call, default_days=days)
    frame = call.ctx.call_akshare(
        "stock_restricted_release_detail_em",
        start_date=start,
        end_date=end,
    )
    records = [
        row
        for row in records_from_frame(frame, latest_first=False)
        if str(row.get("股票代码") or "").strip() == code
    ]
    if not records:
        return empty(
            call,
            reason=f"{code} 在 {start}~{end} 没有限售解禁记录。",
            source="akshare.stock_restricted_release_detail_em",
        )
    _sort_records(records, ("解禁时间",))
    records = records[: max(1, min(int(call.params.get("limit") or 20), 100))]
    return ok(
        call,
        records=records,
        data={"code": code, "name": name, "start_date": start, "end_date": end},
        source="akshare.stock_restricted_release_detail_em",
        warnings=["限售解禁计划可能因公告调整而变化，实际解禁以公司公告为准。"],
    )


def institution_survey_lookup(call: ToolCall):
    code, name, _entity = resolve_target(call, "ENTITY_01_01", "ENTITY_02_01")
    if not code:
        return empty(call, reason="缺少公司/证券代码。", source="akshare.stock_jgdy_tj_em")
    days = max(7, min(int(call.params.get("days") or 30), 180))
    start = (call.ctx.today() - timedelta(days=days)).strftime("%Y%m%d")
    frame = call.ctx.call_akshare(
        "stock_jgdy_tj_em", date=start, timeout=60
    )
    records = [
        row
        for row in records_from_frame(frame, latest_first=False)
        if str(row.get("代码") or "").strip() == code
    ]
    if not records:
        return empty(
            call,
            reason=f"{code} 自 {start} 起没有机构调研记录。",
            source="akshare.stock_jgdy_tj_em",
        )
    _sort_records(records, ("接待日期", "公告日期"))
    records = records[: max(1, min(int(call.params.get("limit") or 20), 100))]
    return ok(
        call,
        records=records,
        data={
            "code": code,
            "name": name,
            "start_date": start,
            "returned": len(records),
        },
        source="akshare.stock_jgdy_tj_em",
        warnings=[
            "机构调研记录来自东方财富互动调研统计，接待机构数量为披露值；"
            "调研不代表机构实际买卖。"
        ],
    )
