# -*- coding: utf-8 -*-
"""A 股交易日历：用于日期窗口对齐与逐日抓取，避免周末/节假日空请求。

Fail-Closed：只按已校验交易日历回答。数据源不可用、日历为空或目标日期
超出覆盖范围时一律抛出 ``CalendarUnavailable``，绝不按「周一至周五」近似。
"""

from __future__ import annotations

import threading
import time
from datetime import date, timedelta
from typing import Iterable

from ...market.calendar import CalendarUnavailable
from .context import ToolContext, ToolUnavailable

__all__ = [
    "CalendarUnavailable",
    "TradingCalendar",
    "calendar_for",
    "latest_trading_day",
    "recent_trading_days",
]

CALENDAR_TTL_SECONDS = 86400
FALLBACK_TTL_SECONDS = 600


class TradingCalendar:
    def __init__(self, dates: Iterable[date] = (), *, source: str = "unavailable") -> None:
        self.dates = set(dates)
        # 没有日期集合等价于日历不可用，来源必须显式标记为 unavailable。
        self.source = source if self.dates else "unavailable"
        self.min_date = min(self.dates) if self.dates else None
        self.max_date = max(self.dates) if self.dates else None

    @property
    def degraded(self) -> bool:
        return not self.dates or self.source == "unavailable"

    def _require_coverage(self, day: date) -> None:
        if not self.dates:
            raise CalendarUnavailable("交易日历不可用，无法判断交易日")
        if self.min_date is not None and self.max_date is not None and self.min_date <= day <= self.max_date:
            return
        raise CalendarUnavailable("目标日期超出交易日历覆盖区间")

    def is_trading_day(self, day: date) -> bool:
        self._require_coverage(day)
        return day in self.dates

    def latest_on_or_before(self, day: date) -> date:
        """返回 ``day`` 当天或之前最近的交易日；超出覆盖区间即拒绝。"""

        self._require_coverage(day)
        if day in self.dates:
            return day
        candidate = day - timedelta(days=1)
        while candidate >= self.min_date:
            if candidate in self.dates:
                return candidate
            candidate -= timedelta(days=1)
        raise CalendarUnavailable("目标日期之前没有已核对的交易日")  # pragma: no cover

    def previous_trading_day(self, day: date) -> date:
        self._require_coverage(day)
        return self.latest_on_or_before(day - timedelta(days=1))

    def recent_trading_days(self, count: int, *, end: date | None = None) -> list[date]:
        """返回最近 ``count`` 个交易日，最新在前；覆盖不足即拒绝。"""

        if count <= 0:
            return []
        cursor = self.latest_on_or_before(end or date.today())
        result: list[date] = []
        while len(result) < count:
            result.append(cursor)
            cursor = self.previous_trading_day(cursor)
        return result


def _parse_frame_dates(frame) -> list[date]:
    dates: list[date] = []
    try:
        column = frame["trade_date"]
    except (KeyError, TypeError, IndexError):
        return dates
    for value in column:
        if isinstance(value, date):
            dates.append(value)
            continue
        text = str(value)[:10]
        try:
            dates.append(date.fromisoformat(text))
        except ValueError:
            continue
    return dates


def _build_calendar(ctx: ToolContext) -> TradingCalendar:
    # 离线测试兼容路径：测试注入假 akshare 模块时仍走 ctx.call_akshare。
    if getattr(ctx, "_akshare", None) is not None:
        try:
            frame = ctx.call_akshare("tool_trade_date_hist_sina")
        except ToolUnavailable:
            return TradingCalendar(source="unavailable")
        dates = _parse_frame_dates(frame)
        if not dates:
            return TradingCalendar(source="unavailable")
        return TradingCalendar(dates, source="akshare")
    gateway = getattr(ctx, "data_plane_gateway", None)
    if gateway is not None:
        # Only an explicitly requested calendar may make an extra source call.
        # A warning about staleness is not such a request.
        return getattr(ctx,"verified_calendar",None) or TradingCalendar(source="unavailable")
    # 生产路径：读取/刷新已校验交易日历；不可用时绝不猜测工作日。
    try:
        from ...market.calendar import TradingCalendar as VerifiedCalendar

        doc = VerifiedCalendar().refresh()
        dates = [date.fromisoformat(item) for item in doc["trading_days"]]
        if not dates:
            return TradingCalendar(source="unavailable")
        return TradingCalendar(dates, source="sina")
    except CalendarUnavailable:
        return TradingCalendar(source="unavailable")
    except Exception:
        return TradingCalendar(source="unavailable")


class _CalendarHolder:
    def __init__(self) -> None:
        self.calendar: TradingCalendar | None = None
        self.expires_at = 0.0
        self.lock = threading.Lock()


def calendar_for(ctx: ToolContext) -> TradingCalendar:
    """取当前工具上下文的交易日历；同一进程内缓存一天，失败时短缓存。"""

    holder = getattr(ctx, "_trading_calendar_holder", None)
    if holder is None:
        holder = _CalendarHolder()
        setattr(ctx, "_trading_calendar_holder", holder)

    now = time.monotonic()
    with holder.lock:
        if holder.calendar is not None and now < holder.expires_at:
            return holder.calendar
        calendar = _build_calendar(ctx)
        holder.calendar = calendar
        holder.expires_at = now + (
            FALLBACK_TTL_SECONDS if calendar.degraded else CALENDAR_TTL_SECONDS
        )
        return calendar


def latest_trading_day(ctx: ToolContext, day: date) -> date:
    return calendar_for(ctx).latest_on_or_before(day)


def recent_trading_days(
    ctx: ToolContext, count: int, *, end: date | None = None
) -> list[date]:
    # 用上下文时钟而不是系统时钟，保证回放/测试可复现。
    return calendar_for(ctx).recent_trading_days(count, end=end or ctx.today())