# -*- coding: utf-8 -*-
"""本地持久化日线增量缓存 ``market_daily_bars``。

硬性规则：
- 按 ``(symbol, asset_class, adjustment, trade_date)`` 严格分键，绝不跨口径混拼；
- 只接收合法 OHLCV 记录；``completed_cutoff`` 之后的当日盘中半成品日线一律跳过；
- 前/后复权（qfq/hfq）必须整窗覆盖刷新（``replace_window=True``），防止除权除息
  导致的价格断层；绝不跨日增量拼接复权序列；
- 量核验不满足时绝不返回未核验成交量缓存。
"""

from __future__ import annotations

import time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable
from zoneinfo import ZoneInfo

from ..contracts import Invalid
from ..research_partner.adapters.sqlite_store import SqliteBusinessStore
from .contracts import ADJUSTMENTS, ASSET_CLASSES
from .providers.common import clean_number, map_field_aliases, parse_day

SHANGHAI = ZoneInfo("Asia/Shanghai")
_ADJUSTED = ("qfq", "hfq")

_DATE_KEYS = ("date", "trade_date", "日期")
_PRICE_KEYS = ("open", "high", "low", "close")


def _iso_from_epoch(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat()


class DailyBarCache:
    """SQLite 日线缓存；一个实例对应一个业务 SQLite 库。"""

    def __init__(
        self, store: SqliteBusinessStore, *, clock: Callable[[], float] | None = None
    ) -> None:
        self.store = store
        self._clock = clock or time.time

    # ── 参数与记录校验 ──────────────────────────────────────────────

    def _validate_partition(self, symbol: Any, asset_class: Any, adjustment: Any) -> str:
        if not isinstance(symbol, str) or not symbol.strip():
            raise Invalid("日线缓存需要明确的 symbol")
        if asset_class not in ASSET_CLASSES:
            raise Invalid(f"不支持的资产类别: {asset_class}")
        if adjustment not in ADJUSTMENTS:
            raise Invalid(f"不支持的复权口径: {adjustment}")
        return symbol.strip()

    @staticmethod
    def _normalize_record(record: dict[str, Any], cutoff: str | None) -> dict[str, Any] | None:
        """归一化单条记录；非法 OHLCV 返回 None（整行丢弃）。"""

        day: str | None = None
        for key in _DATE_KEYS:
            if key in record and record[key] is not None:
                day = parse_day(record[key])
                if day is not None:
                    break
        if day is None:
            return None
        if cutoff is not None and day > cutoff:
            return None
        source = map_field_aliases(record)
        prices: dict[str, float] = {}
        for key in _PRICE_KEYS:
            value = clean_number(source.get(key))
            if value is None or value <= 0:
                return None
            prices[key] = value
        if prices["high"] < max(prices["open"], prices["close"], prices["low"]):
            return None
        if prices["low"] > min(prices["open"], prices["close"]):
            return None

        def nonnegative(key: str) -> float | None:
            value = clean_number(source.get(key))
            return value if value is not None and value >= 0 else None

        return {
            "trade_date": day,
            "open": prices["open"],
            "high": prices["high"],
            "low": prices["low"],
            "close": prices["close"],
            "volume": nonnegative("volume"),
            "amount": nonnegative("amount"),
        }

    # ── 写入 ────────────────────────────────────────────────────────

    def upsert_bars(
        self,
        symbol: str,
        asset_class: str,
        adjustment: str,
        records: list[dict[str, Any]] | tuple[dict[str, Any], ...],
        *,
        provider_id: str,
        volume_verified: bool = False,
        volume_unit: str = "unknown",
        volume_unit_evidence: str | None = None,
        replace_window: bool = False,
        completed_cutoff: str | None = None,
    ) -> int:
        """归一化后批量写入；返回写入的有效行数。

        ``replace_window=True`` 且口径为 qfq/hfq 时，先在事务中删除该分区全部旧行
        再写入，整窗覆盖防止复权断层；其余情况按主键增量 upsert。
        """

        symbol = self._validate_partition(symbol, asset_class, adjustment)
        if not isinstance(provider_id, str) or not provider_id.strip():
            raise Invalid("日线缓存写入需要 provider_id")
        cutoff: str | None = None
        if completed_cutoff is not None:
            cutoff = parse_day(completed_cutoff)
            if cutoff is None:
                raise Invalid("completed_cutoff 必须是有效的 YYYY-MM-DD 日期")
        rows: list[dict[str, Any]] = []
        seen: set[str] = set()
        for record in records or ():
            if not isinstance(record, dict):
                continue
            normalized = self._normalize_record(record, cutoff)
            if normalized is None or normalized["trade_date"] in seen:
                continue
            seen.add(normalized["trade_date"])
            rows.append(normalized)
        if not rows:
            return 0
        unit = volume_unit if isinstance(volume_unit, str) and volume_unit else "unknown"
        evidence = (
            volume_unit_evidence
            if isinstance(volume_unit_evidence, str) and volume_unit_evidence
            else None
        )
        verified = 1 if volume_verified else 0
        updated_at = _iso_from_epoch(self._clock())
        replace = bool(replace_window) and adjustment in _ADJUSTED
        with self.store.transaction():
            connection = self.store._connect()
            if replace:
                connection.execute(
                    "DELETE FROM market_daily_bars "
                    "WHERE symbol=? AND asset_class=? AND adjustment=?",
                    (symbol, asset_class, adjustment),
                )
            connection.executemany(
                "INSERT OR REPLACE INTO market_daily_bars("
                "symbol, asset_class, adjustment, trade_date, open, high, low, close, "
                "volume, amount, provider_id, volume_verified, volume_unit, "
                "volume_unit_evidence, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    (
                        symbol,
                        asset_class,
                        adjustment,
                        row["trade_date"],
                        row["open"],
                        row["high"],
                        row["low"],
                        row["close"],
                        row["volume"],
                        row["amount"],
                        provider_id,
                        verified,
                        unit,
                        evidence,
                        updated_at,
                    )
                    for row in rows
                ],
            )
        return len(rows)

    # ── 读取与规划 ──────────────────────────────────────────────────

    def query_bars(
        self,
        symbol: str,
        asset_class: str,
        adjustment: str,
        start_date: str,
        end_date: str,
        *,
        requires_volume_verified: bool = False,
    ) -> dict[str, Any]:
        """查询 ``[start_date, end_date]`` 窗口；``requires_volume_verified`` 时
        窗口内任一行未核验则整体视为未命中（空记录），绝不返回未核验量缓存。"""

        symbol = self._validate_partition(symbol, asset_class, adjustment)
        start = parse_day(start_date)
        end = parse_day(end_date)
        if start is None or end is None or start > end:
            raise Invalid("查询窗口必须是有效的日期区间")
        connection = self.store._connect()
        window_rows = connection.execute(
            "SELECT * FROM market_daily_bars "
            "WHERE symbol=? AND asset_class=? AND adjustment=? "
            "AND trade_date >= ? AND trade_date <= ? ORDER BY trade_date ASC",
            (symbol, asset_class, adjustment, start, end),
        ).fetchall()
        overall = connection.execute(
            "SELECT MIN(trade_date) AS first_date, MAX(trade_date) AS last_date "
            "FROM market_daily_bars WHERE symbol=? AND asset_class=? AND adjustment=?",
            (symbol, asset_class, adjustment),
        ).fetchone()
        result: dict[str, Any] = {
            "records": [],
            "earliest_date": None,
            "latest_date": None,
            "overall_earliest": overall["first_date"],
            "overall_latest": overall["last_date"],
            "provider_id": None,
            "volume_verified": False,
            "volume_unit": "unknown",
            "volume_unit_evidence": None,
            "updated_at": None,
        }
        if not window_rows:
            return result
        verified = all(int(row["volume_verified"]) == 1 for row in window_rows)
        if requires_volume_verified and not verified:
            return result
        latest = window_rows[-1]
        result["records"] = [dict(row) for row in window_rows]
        result["earliest_date"] = window_rows[0]["trade_date"]
        result["latest_date"] = latest["trade_date"]
        result["provider_id"] = latest["provider_id"]
        result["volume_verified"] = verified
        result["volume_unit"] = latest["volume_unit"]
        result["volume_unit_evidence"] = latest["volume_unit_evidence"]
        result["updated_at"] = latest["updated_at"]
        return result

    def _fresh_enough(self, updated_at: str | None) -> bool:
        """qfq/hfq 命中条件：更新时间必须属于同一上海自然日且未明显倒流。"""

        if not updated_at:
            return False
        try:
            stamp = datetime.fromisoformat(updated_at)
        except (TypeError, ValueError):
            return False
        if stamp.tzinfo is None:
            stamp = stamp.replace(tzinfo=timezone.utc)
        now_epoch = self._clock()
        if now_epoch < stamp.timestamp() - 60:
            return False
        now_day = datetime.fromtimestamp(now_epoch, SHANGHAI).date()
        updated_day = stamp.astimezone(SHANGHAI).date()
        return now_day == updated_day

    def plan_fetch(
        self,
        symbol: str,
        asset_class: str,
        adjustment: str,
        start_date: str,
        end_date: str,
        *,
        completed_cutoff: str,
        expected_sessions: list[str] | None = None,
        requires_volume_verified: bool = False,
    ) -> dict[str, Any]:
        """规划抓取模式：``hit`` / ``incremental`` / ``full``。

        - ``effective_end = min(end_date, completed_cutoff)``；请求完全落在
          completed_cutoff 之后时一律 ``full``；
        - 不复权（none）：窗口被缓存完整覆盖 → ``hit``；尾部缺口且头部满足 →
          ``incremental``（只抓 ``latest_date + 1`` 至 ``end_date``）；否则 ``full``；
        - 前/后复权（qfq/hfq）：禁止跨日增量拼接，仅当缓存覆盖窗口且最新写入
          属于同一上海自然日或距今不超过 12 小时才 ``hit``，否则 ``full``。
        """

        symbol = self._validate_partition(symbol, asset_class, adjustment)
        start = parse_day(start_date)
        end = parse_day(end_date)
        cutoff = parse_day(completed_cutoff)
        if start is None or end is None or cutoff is None or start > end:
            raise Invalid("抓取规划需要有效的日期区间与 completed_cutoff")
        effective_end = min(end, cutoff)
        plan: dict[str, Any] = {
            "mode": "full",
            "fetch_start": None,
            "fetch_end": None,
            "effective_end": effective_end,
            "cached_records": [],
            "earliest_date": None,
            "latest_date": None,
            "provider_id": None,
            "volume_verified": False,
            "volume_unit": "unknown",
            "volume_unit_evidence": None,
            "updated_at": None,
        }
        if start > cutoff:
            return plan
        cached = self.query_bars(
            symbol,
            asset_class,
            adjustment,
            start,
            end,
            requires_volume_verified=requires_volume_verified,
        )
        records = cached["records"]
        if not records:
            return plan
        plan["cached_records"] = records
        plan["earliest_date"] = cached["earliest_date"]
        plan["latest_date"] = cached["latest_date"]
        plan["provider_id"] = cached["provider_id"]
        plan["volume_verified"] = cached["volume_verified"]
        plan["volume_unit"] = cached["volume_unit"]
        plan["volume_unit_evidence"] = cached["volume_unit_evidence"]
        plan["updated_at"] = cached["updated_at"]
        earliest = cached["earliest_date"]
        latest = cached["latest_date"]
        if earliest is None or latest is None:  # pragma: no cover - query_bars 保证 records 非空时必非 None
            return plan

        # 复用上方在 [start, effective_end] 过滤后的 sessions（若有）。
        sessions = (
            [item for item in (expected_sessions or ()) if start <= item <= effective_end]
            if expected_sessions
            else []
        )
        if adjustment == "none":
            if sessions:
                cached_dates = {row["trade_date"] for row in records}
                if all(item in cached_dates for item in sessions):
                    plan["mode"] = "hit"
                    return plan
                if latest < effective_end and all(
                    item in cached_dates for item in sessions if item <= latest
                ):
                    plan["mode"] = "incremental"
                    plan["fetch_start"] = (
                        date.fromisoformat(latest) + timedelta(days=1)
                    ).isoformat()
                    plan["fetch_end"] = end
                return plan
            if earliest <= start and latest >= effective_end:
                plan["mode"] = "hit"
                return plan
            if latest < effective_end and earliest <= start:
                plan["mode"] = "incremental"
                plan["fetch_start"] = (
                    date.fromisoformat(latest) + timedelta(days=1)
                ).isoformat()
                plan["fetch_end"] = end
            return plan

        # qfq / hfq：覆盖窗口 + 新鲜度同时满足才允许命中，否则整窗重取。
        if sessions:
            cached_dates = {row["trade_date"] for row in records}
            covered = all(item in cached_dates for item in sessions)
        else:
            covered = earliest <= start and latest >= effective_end
        if covered and self._fresh_enough(cached["updated_at"]):
            plan["mode"] = "hit"
        return plan

    # ── 失效与统计 ──────────────────────────────────────────────────

    def invalidate(
        self,
        symbol: str,
        *,
        asset_class: str | None = None,
        adjustment: str | None = None,
    ) -> int:
        """删除缓存行；返回删除行数。可按资产类别/复权口径收窄。"""

        if not isinstance(symbol, str) or not symbol.strip():
            raise Invalid("日线缓存失效需要明确的 symbol")
        sql = "DELETE FROM market_daily_bars WHERE symbol=?"
        params: list[Any] = [symbol.strip()]
        if asset_class is not None:
            if asset_class not in ASSET_CLASSES:
                raise Invalid(f"不支持的资产类别: {asset_class}")
            sql += " AND asset_class=?"
            params.append(asset_class)
        if adjustment is not None:
            if adjustment not in ADJUSTMENTS:
                raise Invalid(f"不支持的复权口径: {adjustment}")
            sql += " AND adjustment=?"
            params.append(adjustment)
        with self.store.transaction():
            cursor = self.store._connect().execute(sql, tuple(params))
            return int(cursor.rowcount)

    def stats(self) -> dict[str, Any]:
        """缓存总体统计：总行数、符号数与按分区的明细。"""

        connection = self.store._connect()
        total = connection.execute(
            "SELECT COUNT(*) AS n FROM market_daily_bars"
        ).fetchone()["n"]
        symbols = connection.execute(
            "SELECT COUNT(DISTINCT symbol) AS n FROM market_daily_bars"
        ).fetchone()["n"]
        rows = connection.execute(
            "SELECT symbol, asset_class, adjustment, COUNT(*) AS bars, "
            "MIN(trade_date) AS earliest_date, MAX(trade_date) AS latest_date "
            "FROM market_daily_bars "
            "GROUP BY symbol, asset_class, adjustment "
            "ORDER BY symbol, asset_class, adjustment"
        ).fetchall()
        return {
            "total_bars": int(total),
            "symbols": int(symbols),
            "breakdown": [dict(row) for row in rows],
        }