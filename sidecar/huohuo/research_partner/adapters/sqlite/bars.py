"""兼容日线缓存的 SQLite 读写。"""
from __future__ import annotations

from ...repositories.records import Record
from .base import SQLiteQueries


class Bars(SQLiteQueries):
    def delete_window(self, symbol, asset_class, adjustment) -> int:
        return self._write(
            "DELETE FROM market_daily_bars WHERE symbol=? AND asset_class=? AND adjustment=?",
            (symbol, asset_class, adjustment),
        )

    def save_many(self, rows) -> int:
        return self._many(
            """
            INSERT OR REPLACE INTO market_daily_bars(symbol, asset_class, adjustment, trade_date, open, high,
            low, close, volume, amount, provider_id, volume_verified, volume_unit, volume_unit_evidence,
            updated_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            rows,
        )

    def list_window(self, symbol, asset_class, adjustment, start, end) -> list[Record]:
        return self._all(
            """
            SELECT *
            FROM market_daily_bars
            WHERE symbol=? AND asset_class=? AND adjustment=? AND trade_date >= ? AND trade_date <= ?
            ORDER BY trade_date ASC
            """,
            (symbol, asset_class, adjustment, start, end),
        )

    def bounds(self, symbol, asset_class, adjustment) -> Record | None:
        return self._one(
            """
            SELECT MIN(trade_date) AS first_date, MAX(trade_date) AS last_date
            FROM market_daily_bars
            WHERE symbol=? AND asset_class=? AND adjustment=?
            """,
            (symbol, asset_class, adjustment),
        )

    def count(self) -> Record | None:
        return self._one("SELECT COUNT(*) AS n FROM market_daily_bars")

    def count_symbols(self) -> Record | None:
        return self._one("SELECT COUNT(DISTINCT symbol) AS n FROM market_daily_bars")

    def partitions(self) -> list[Record]:
        return self._all(
            """
            SELECT symbol, asset_class, adjustment, COUNT(*) AS bars, MIN(trade_date) AS earliest_date,
            MAX(trade_date) AS latest_date
            FROM market_daily_bars
            GROUP BY symbol, asset_class, adjustment
            ORDER BY symbol, asset_class, adjustment
            """,
        )

    def invalidate(self, symbol: str, asset_class: str | None, adjustment: str | None) -> int:
        sql = "DELETE FROM market_daily_bars WHERE symbol=?"
        params = [symbol]
        if asset_class is not None:
            sql += " AND asset_class=?"
            params.append(asset_class)
        if adjustment is not None:
            sql += " AND adjustment=?"
            params.append(adjustment)
        return self._write(sql, params)
