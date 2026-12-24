# -*- coding: utf-8 -*-
"""标准适配器共享工具：字段别名归一、OHLCV 清洗、窗口裁剪与回看估计。

各数据源返回的行结构差异很大（中英文键、日期格式、缺失字段）；本模块把
它们收敛成统一的最小记录 ``{"date", "open", "high", "low", "close", "volume",
"amount"}``，供适配器与日线缓存共同使用。零网络、零第三方依赖。
"""

from __future__ import annotations

import math
from datetime import date, datetime
from typing import Any, Iterable

from ..registry import BUILTIN_PROVIDER_SPECS, ProviderMeta

_FIELD_ALIASES = {
    "日期": "date",
    "date": "date",
    "day": "date",
    "开盘": "open",
    "open": "open",
    "最高": "high",
    "high": "high",
    "最低": "low",
    "low": "low",
    "收盘": "close",
    "close": "close",
    "成交量": "volume",
    "volume": "volume",
    "成交额": "amount",
    "amount": "amount",
}

_OHLCV_KEYS = ("open", "high", "low", "close", "volume", "amount")


def builtin_meta(provider_id: str) -> ProviderMeta:
    """按 ID 取内置元数据；缺失说明装配清单被破坏，直接报错。"""

    for meta in BUILTIN_PROVIDER_SPECS:
        if meta.provider_id == provider_id:
            return meta
    raise KeyError(f"内置数据源元数据缺失: {provider_id}")  # pragma: no cover


def parse_day(value: Any) -> str | None:
    """把 date/datetime/常见字符串日期归一为 ``YYYY-MM-DD``；无法识别返回 None。"""

    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, str):
        text = value.strip()
        if len(text) >= 10 and text[4:5] == "-":
            try:
                return date.fromisoformat(text[:10]).isoformat()
            except ValueError:
                return None
        if len(text) == 8 and text.isdigit():
            try:
                return date.fromisoformat(f"{text[:4]}-{text[4:6]}-{text[6:]}").isoformat()
            except ValueError:
                return None
    return None


def clean_number(value: Any) -> float | None:
    """清洗为有限浮点数；None、布尔、非数值与 NaN/Inf 一律返回 None。"""

    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return number


def map_field_aliases(row: dict[str, Any]) -> dict[str, Any]:
    """把一行原始记录的中英文字段映射为统一英文键；未声明字段丢弃。"""

    mapped: dict[str, Any] = {}
    for key, value in row.items():
        if not isinstance(key, str):
            continue
        target = _FIELD_ALIASES.get(key.strip())
        if target is not None:
            mapped[target] = value
    return mapped


def normalize_ohlcv_records(
    raw_rows: Iterable[Any],
    *,
    start_date: str | None = None,
    end_date: str | None = None,
) -> list[dict[str, Any]]:
    """统一映射中英文字段，清洗非有限浮点数，按窗口过滤并按日期升序。

    - 日期取自 ``日期``/``date``/``day``，无法识别的行整行跳过；
    - 同一日期重复时后出现的行覆盖先出现的行（来源通常按时间追加）；
    - ``start_date``/``end_date`` 为 ``YYYY-MM-DD``，None 表示该侧不限制。
    """

    start = parse_day(start_date) if start_date is not None else None
    end = parse_day(end_date) if end_date is not None else None
    merged: dict[str, dict[str, Any]] = {}
    for row in raw_rows or ():
        if not isinstance(row, dict):
            continue
        source = map_field_aliases(row)
        day = parse_day(source.get("date")) if source.get("date") is not None else None
        if day is None:
            continue
        if start is not None and day < start:
            continue
        if end is not None and day > end:
            continue
        record: dict[str, Any] = {"date": day}
        for key in _OHLCV_KEYS:
            record[key] = clean_number(source.get(key))
        merged[day] = record
    return [merged[key] for key in sorted(merged)]


def estimate_lookback_bars(start_date: str | None, end_date: str | None, *, default_bars: int = 120) -> int:
    """按窗口日历天数估算需要回看的 K 线根数（约 5/7 为交易日，至少 20）。

    日期缺失或非法时返回 ``default_bars``。调用方（如 BaoStock）可自行收紧
    到其接口允许的范围，再由 ``normalize_ohlcv_records`` 精确裁剪。
    """

    start = parse_day(start_date) if start_date is not None else None
    end = parse_day(end_date) if end_date is not None else None
    if start is None or end is None:
        return int(default_bars)
    span = (date.fromisoformat(end) - date.fromisoformat(start)).days + 1
    if span <= 0:
        return int(default_bars)
    trading_days = max(1, math.ceil(span * 5 / 7))
    return max(int(trading_days), 20)