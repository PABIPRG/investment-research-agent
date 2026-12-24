"""Specific transaction keys on the existing principal-scoped investment ledger."""
from __future__ import annotations

import re
from unicodedata import normalize
from datetime import date, datetime
from zoneinfo import ZoneInfo

from ..contracts import Invalid
from ..execution import Conflict
from ..research_entities.security_identity import binding_version, check_listing
from ..research_entities.market_directory import BSE_CODES, BSE_SOURCE

MARKETS = ("BSE", "HKEX")
NO_PRICE_ALERT = "可以保存持仓，北交所暂不支持自动价格提醒。"
LOCAL_CLEAR_NOTICE = "只清零火火里的持仓，保留自选和历史记录。不新增卖出成交，不计算回款或已实现盈亏。"


def venue(binding):
    return (binding or {}).get("identifiers", {}).get("exchange")


def is_listed_code(code):
    # A format hint only, never permission to record, monitor or value a security.
    return isinstance(code, str) and bool(re.fullmatch(r"92[0-9]{4}|[0-9]{5}", code))


def is_bse_clear(command, payload):
    code, quantity = payload.get("ticker"), payload.get("quantity")
    return (command == "holding" and type(quantity) in (int, float) and quantity == 0
            and isinstance(code, str) and re.fullmatch("92[0-9]{4}", code) is not None)


def _check_local_clear(document, payload, binding, reference):
    """Use only the current owner's recorded position, including when replaying a preview."""
    from .names import recorded_names
    code = payload["ticker"]
    positions = [row for row in document["default"] if row["ticker"] == code]
    if len(positions) != 1 or positions[0]["quantity"] <= 0:
        raise Conflict("当前账户没有这笔北交所持仓，请刷新持仓列表")
    if not binding or binding != document.get("security_bindings", {}).get(code):
        raise Conflict("持仓的证券身份已变化，请刷新后重新核对")
    expected = {k: binding.get(k) for k in ("entity_id", "instrument_key", "identity_version")}
    if not all(expected.values()) or reference != expected:
        raise Conflict("请使用当前持仓中已核实的证券身份清零")
    check_listing(binding, code)
    if binding["identity_version"] != binding_version(binding):
        raise Conflict("持仓的证券身份版本不符，请核对原记录")
    # A trade may have been recorded without a name. Never fill it from a later directory.
    if payload.get("name") != recorded_names(document).get(code, code):
        raise Invalid("证券名称与已保存的持仓不符，请核对原记录")


def selection_code(payload):
    code, ref = payload.get("ticker"), payload.get("security")
    key = ref.get("instrument_key") if isinstance(ref, dict) else None
    if isinstance(key, str) and key.startswith("BSE:"):
        current = key[4:]
        if isinstance(code, str) and re.fullmatch("[48][0-9]{5}", code) and re.fullmatch("92[0-9]{4}", current):
            return current
    return code


def trade_code(binding, timestamp):
    """A historical transaction keeps its then-current exchange key, never a calculated prefix."""
    if not isinstance(timestamp, str):
        raise Invalid("请填写有效的成交时间")
    try:
        stamp = datetime.fromisoformat(timestamp)
    except ValueError:
        raise Invalid("请填写有效的成交时间") from None
    if stamp.tzinfo is None:
        raise Invalid("成交时间必须包含时区")
    day = stamp.astimezone(ZoneInfo("Asia/Shanghai")).date()
    code = binding["identifiers"]["security_code"]
    attrs = binding["attributes"]
    if attrs.get("listing_date") and day < date.fromisoformat(attrs["listing_date"]):
        raise Invalid("成交日期早于已核实的上市日期")
    if day >= date(2025, 10, 9):
        return code
    if (attrs.get("previous_code") and attrs.get("code_valid_from") == "2025-10-09"
            and attrs.get("mapping_source") == BSE_SOURCE
            and re.fullmatch("[48][0-9]{5}", attrs["previous_code"])
            and (code not in BSE_CODES or attrs["previous_code"] == BSE_CODES[code][0])):
        return attrs["previous_code"]
    # Only originally issued 920 securities may use a 920 key before the switch.
    if code not in BSE_CODES and attrs.get("original_code") == code:
        return code
    raise Invalid("缺少成交当日的新旧代码对应依据，请核对原始成交")


def prepare(document, command, payload, binding, reference):
    """Recheck a selected listing on preview and commit. Stored trades can always be corrected locally."""
    from ..research_entities.security_search import cached_name
    if command not in ("holding", "watchlist", "trade"):
        return
    if is_bse_clear(command, payload):
        _check_local_clear(document, payload, binding, reference)
        return LOCAL_CLEAR_NOTICE
    code = payload.get("ticker")
    market = venue(binding)
    if market not in MARKETS:
        if is_listed_code(code):
            raise Invalid("请先按交易所名录搜索并选择证券")
        return
    canonical = binding["identifiers"]["security_code"]
    check_listing(binding, canonical)
    removing = command == "watchlist" and payload.get("remove") is True
    if not removing:
        if market == "HKEX" and command != "watchlist":
            raise Invalid("港股目前可研究、加入自选，尚未开放多币种记账")
        if reference is None:
            raise Invalid("请重新搜索并选择待保存的证券")
        fresh = cached_name(canonical, entity_id=binding["entity_id"], instrument_key=binding["instrument_key"])
        if (not fresh or fresh["instrument_key"] != binding["instrument_key"]
                or fresh["identity_version"] != binding["identity_version"]):
            raise Conflict("证券身份已过期或发生变化，请重新搜索并预览")
        check_listing(fresh, canonical)
        name = payload.get("name")
        if name is not None:
            names = {normalize("NFKC", n).strip().casefold()
                     for n in [fresh["name"], *fresh.get("aliases", [])] if not n.isdigit()}
            if not isinstance(name, str) or normalize("NFKC", name).strip().casefold() not in names:
                raise Invalid("证券名称与所选交易所记录不符，请重新选择")
    elif document.get("security_bindings", {}).get(code) != binding:
        raise Conflict("该自选证券已变化，请刷新")
    if canonical != code:
        if (command != "trade" or market != "BSE" or code != binding["attributes"].get("previous_code")
                or trade_code(binding, payload.get("traded_at")) != code):
            raise Invalid("原代码和成交时间不符，请核对北交所换码日期")
        payload["ticker"] = canonical


def record_trade(entry, binding, *, revision):
    if venue(binding) != "BSE":
        return
    original = trade_code(binding, entry["traded_at"])
    if revision and entry.get("trade_ticker", original) != original:
        raise Invalid("修订时间跨越换码日，请核对原成交并撤销后重新录入")
    entry["trade_ticker"] = original
    entry["trade_instrument_key"] = "BSE:" + original
    entry["security_id"] = binding["entity_id"]
    entry["currency"] = "CNY"


def display_trade(row):
    if "trade_ticker" not in row:
        return row
    code = row["trade_ticker"]
    return {**row, "position_ticker": row["ticker"], "ticker": code,
            "instrument_key": row["trade_instrument_key"],
            "identifiers": {**row["identifiers"], "security_code": code}}


def display_revisions(revisions, trades):
    """Use the immutable transaction identity without copying its current amount into history."""
    if not revisions:
        return []
    indexed = {t["request_id"]: t for t in trades if t["exchange"] == "BSE" and "position_ticker" in t}
    result = []
    for item in revisions:
        trade = indexed.get(item.get("trade_request_id"))
        previous = item.get("previous") or {}
        if trade and previous.get("ticker") == trade["position_ticker"]:
            keys = ("ticker", "position_ticker", "exchange", "instrument_key", "currency", "quantity_unit")
            original = {**previous, **{key: trade[key] for key in keys}}
            item = {**item, "previous": original}
        result.append(item)
    return result
