"""策略信号与模拟持仓的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator

from ...repositories.records import Record
from .base import SQLiteQueries


class Signals(SQLiteQueries):
    def find(self, principal, source_id) -> Record | None:
        return self._one("SELECT * FROM strategy_signals WHERE principal=? AND id=?", (principal, source_id))

    def with_strategy(self, source_id, principal) -> Record | None:
        return self._one(
            """
            SELECT s.*, d.document AS strategy_document
            FROM strategy_signals s
            JOIN strategy_documents d ON d.principal=s.principal AND d.collection='strategies' AND
            d.id=s.strategy_id
            WHERE s.id=? AND s.principal=?
            """,
            (source_id, principal),
        )

    def positions_for_deletion(self, principal, strategy_id) -> Iterator[Record]:
        return self._rows(
            "SELECT * FROM strategy_positions WHERE principal=? AND strategy_id=?",
            (principal, strategy_id),
        )

    def signals_for_deletion(self, principal, strategy_id) -> Iterator[Record]:
        return self._rows(
            "SELECT * FROM strategy_signals WHERE principal=? AND strategy_id=?",
            (principal, strategy_id),
        )

    def remove_positions(self, principal, strategy_id) -> int:
        return self._write(
            "DELETE FROM strategy_positions WHERE principal=? AND strategy_id=?",
            (principal, strategy_id),
        )

    def remove_signals(self, principal, strategy_id) -> int:
        return self._write(
            "DELETE FROM strategy_signals WHERE principal=? AND strategy_id=?",
            (principal, strategy_id),
        )

    def save_position(
        self, *, principal, strategy_id, symbol, name, status, quantity, avg_cost, entry_date, last_price,
        market_value, cash, equity, signal_intent, track_from, updated_day, updated_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO strategy_positions(principal, strategy_id, symbol, name, status, quantity, avg_cost,
            entry_date, last_price, market_value, cash, equity, signal_intent, track_from, updated_day,
            updated_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(principal, strategy_id, symbol) DO UPDATE
            SET name=excluded.name, status=excluded.status, quantity=excluded.quantity,
            avg_cost=excluded.avg_cost, entry_date=excluded.entry_date, last_price=excluded.last_price,
            market_value=excluded.market_value, cash=excluded.cash, equity=excluded.equity,
            signal_intent=excluded.signal_intent, track_from=excluded.track_from,
            updated_day=excluded.updated_day, updated_at=excluded.updated_at
            """,
            (
                principal, strategy_id, symbol, name, status, quantity, avg_cost, entry_date,
                last_price, market_value, cash, equity, signal_intent, track_from,
                updated_day, updated_at,
            ),
        )

    def add_signal(
        self, *, identifier, principal, strategy_id, strategy_revision, run_id, symbol, name, side,
        signal_date, trade_date, price, quantity, before_quantity, after_quantity, realized_pnl,
        notification_state, evidence, created_at,
    ) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO strategy_signals(id, principal, strategy_id, strategy_revision, run_id,
            symbol, name, side, signal_date, trade_date, price, quantity, before_quantity, after_quantity,
            realized_pnl, notification_state, evidence, created_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                identifier, principal, strategy_id, strategy_revision, run_id, symbol, name,
                side, signal_date, trade_date, price, quantity, before_quantity,
                after_quantity, realized_pnl, notification_state, evidence, created_at,
            ),
        )

    def notified(self, notification_state, signal_id) -> int:
        return self._write(
            "UPDATE strategy_signals SET notification_state=? WHERE id=?",
            (notification_state, signal_id),
        )

    def position_snapshot(self, principal: str, strategy_id: str) -> list[Record]:
        return self._all(
            "SELECT * FROM strategy_positions WHERE principal=? AND strategy_id=? ORDER BY rowid",
            (principal, strategy_id),
        )

    def signal_snapshot(self, principal: str, strategy_id: str) -> list[Record]:
        return self._all(
            "SELECT * FROM strategy_signals WHERE principal=? AND strategy_id=? ORDER BY rowid",
            (principal, strategy_id),
        )

    def positions(self, principal: str, strategy_id: str | None) -> list[Record]:
        sql = "SELECT * FROM strategy_positions WHERE principal=?"
        params = [principal]
        if strategy_id is not None:
            sql += " AND strategy_id=?"
            params.append(strategy_id)
        return self._all(sql + " ORDER BY updated_at DESC, symbol", params)

    def recent(self, principal: str, strategy_id: str | None) -> list[Record]:
        sql = "SELECT * FROM strategy_signals WHERE principal=?"
        params = [principal]
        if strategy_id is not None:
            sql += " AND strategy_id=?"
            params.append(strategy_id)
        return self._all(sql + " ORDER BY created_at DESC, id DESC LIMIT 100", params)
