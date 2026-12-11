# -*- coding: utf-8 -*-
"""Fail-Closed 交易日历封装：绝不按星期猜测交易日。

- 查询只读内存快照，绝不触发网络请求。
- 显式 ``refresh`` 只能在业务事务之外执行，用于刷新快照。
- 快照缺失、缓存超期或日期超出覆盖区间时一律抛出 ``CalendarUnavailable``。
"""

from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any

from ..market.calendar import CalendarUnavailable, TradingCalendar as _VerifiedCalendar

MAX_SNAPSHOT_AGE_SECONDS = 7 * 86400


class FailClosedTradingCalendar:
    """基于已校验交易日历的只读视图；不可用时拒绝回答。"""

    def __init__(self, calendar: _VerifiedCalendar | None = None, **kwargs: Any) -> None:
        self._calendar = calendar if calendar is not None else _VerifiedCalendar(**kwargs)
        self._snapshot_doc: dict[str, Any] | None = None

    @property
    def calendar(self) -> _VerifiedCalendar:
        return self._calendar

    def refresh(self, *, force: bool = False) -> dict[str, Any]:
        """事务外显式刷新；网络与落盘只发生在这里。"""

        doc = self._calendar.refresh(force=force)
        self._snapshot_doc = doc
        return doc

    def _snapshot(self) -> dict[str, Any]:
        doc = self._snapshot_doc
        if doc is None:
            doc = getattr(self._calendar, "_document", None)
        if doc is None:
            raise CalendarUnavailable("交易日历尚未刷新；不能判断是否交易日")
        now = datetime.fromisoformat(self._calendar.now()).astimezone(timezone.utc)
        age = (now - datetime.fromisoformat(doc["observed_at"])).total_seconds()
        if age < -60 or age > MAX_SNAPSHOT_AGE_SECONDS:
            raise CalendarUnavailable("交易日历缓存超过 7 天；不能判断是否交易日")
        return doc

    def _check_day(self, doc: dict[str, Any], day: Any) -> str:
        if not isinstance(day, date) or isinstance(day, datetime):
            raise CalendarUnavailable("需传入明确交易日期")
        if not doc["coverage_start"] <= day.isoformat() <= doc["coverage_end"]:
            raise CalendarUnavailable("日期超出已核对交易日历覆盖区间")
        return day.isoformat()

    def is_trading_day(self, day: date) -> bool:
        doc = self._snapshot()
        target = self._check_day(doc, day)
        return target in set(doc["trading_days"])

    def latest_on_or_before(self, day: date) -> date:
        doc = self._snapshot()
        target = self._check_day(doc, day)
        for item in reversed(doc["trading_days"]):
            if item <= target:
                return date.fromisoformat(item)
        raise CalendarUnavailable("目标日期之前没有已核对的交易日")  # pragma: no cover

    def previous_trading_day(self, day: date) -> date:
        doc = self._snapshot()
        target = self._check_day(doc, day)
        for item in reversed(doc["trading_days"]):
            if item < target:
                return date.fromisoformat(item)
        raise CalendarUnavailable("目标日期之前没有已核对的交易日")

    def recent_trading_days(self, count: int, *, end: date) -> list[date]:
        """返回 ``end`` 当天或之前最近 ``count`` 个交易日，最新在前。"""

        if count <= 0:
            return []
        doc = self._snapshot()
        target = self._check_day(doc, end)
        result: list[date] = []
        for item in reversed(doc["trading_days"]):
            if item <= target:
                result.append(date.fromisoformat(item))
                if len(result) >= count:
                    return result
        raise CalendarUnavailable("交易日历覆盖区间内不足请求的交易日数量")

    def expected_sessions(self, start: date, end: date) -> list[str]:
        """区间 [start, end] 内已核对的交易日（ISO 字符串，升序）。"""

        doc = self._snapshot()
        start_iso = self._check_day(doc, start)
        end_iso = self._check_day(doc, end)
        if start_iso > end_iso:
            raise CalendarUnavailable("日期区间无效：开始日期晚于结束日期")
        return [item for item in doc["trading_days"] if start_iso <= item <= end_iso]