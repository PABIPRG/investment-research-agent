"""策略运行的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator

from ...repositories.records import Record
from .base import SQLiteQueries


class Strategies(SQLiteQueries):
    def cancel_for_removal(self, identifier, principal) -> int:
        return self._write(
            """
            UPDATE strategy_runs
            SET status='cancelled', error='已移除本次使用的来源'
            WHERE id=? AND principal=? AND status='running'
            """,
            (identifier, principal),
        )

    def cancel_for_source(self, execution_id) -> int:
        return self._write(
            """
            UPDATE strategy_runs
            SET status='cancelled', error='策略来源已变化'
            WHERE execution_id=? AND status='running'
            """,
            (execution_id,),
        )

    def evolution_preview(self, principal, source_id) -> Record | None:
        return self._one(
            """
            SELECT document
            FROM strategy_documents
            WHERE principal=? AND collection='evolution_previews' AND id=?
            """,
            (principal, source_id),
        )

    def definitions(self, principal) -> list[Record]:
        return self._all(
            """
            SELECT document
            FROM strategy_documents
            WHERE principal=? AND collection='strategies'
            """,
            (principal,),
        )

    def definition(self, principal, strategy_id) -> Record | None:
        return self._one(
            """
            SELECT document
            FROM strategy_documents
            WHERE principal=? AND collection='strategies' AND id=?
            """,
            (principal, strategy_id),
        )

    def add_event(self, principal, identifier, fingerprint, document, observed_at) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO strategy_events (principal, id, fingerprint, document, observed_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (principal, identifier, fingerprint, document, observed_at),
        )

    def event_documents(self, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT document
            FROM strategy_events
            WHERE principal=?
            ORDER BY observed_at DESC, id
            LIMIT 100
            """,
            (principal,),
        )

    def event(self, principal, identifier) -> Record | None:
        return self._one(
            "SELECT document,fingerprint FROM strategy_events WHERE principal=? AND id=?",
            (principal, identifier),
        )

    def end_run(self, status, error, updated_at, execution_id) -> int:
        return self._write(
            """
            UPDATE strategy_runs
            SET status=?, error=?, updated_at=?
            WHERE execution_id=? AND status='running'
            """,
            (status, error, updated_at, execution_id),
        )

    def event_document(self, principal, event_id) -> Record | None:
        return self._one(
            "SELECT document FROM strategy_events WHERE principal=? AND id=?",
            (principal, event_id),
        )

    def run_id(self, execution_id) -> Record | None:
        return self._one("SELECT id FROM strategy_runs WHERE execution_id=?", (execution_id,))

    def create_background_run(
        self, *, identifier, principal, strategy_id, request_key, action, status, created_at, updated_at,
        source_version, result, error, execution_id,
    ) -> int:
        return self._write(
            """
            INSERT INTO strategy_runs (id, principal, strategy_id, request_key, action, status, created_at,
            updated_at, source_version, result, error, execution_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                identifier, principal, strategy_id, request_key, action, status, created_at,
                updated_at, source_version, result, error, execution_id,
            ),
        )

    def add_subject(self, run_id, principal, strategy_id) -> int:
        return self._write(
            "INSERT INTO strategy_run_subjects (run_id, principal, strategy_id) VALUES (?,?,?)",
            (run_id, principal, strategy_id),
        )

    def skip_run(self, error, run_id) -> int:
        return self._write("UPDATE strategy_runs SET status='skipped',error=? WHERE id=?", (error, run_id))

    def run(self, run_id) -> Record | None:
        return self._one("SELECT * FROM strategy_runs WHERE id=?", (run_id,))

    def activity(self, principal, strategy_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT r.id, r.action, r.created_at, r.status, r.result, r.error
            FROM strategy_run_subjects x
            JOIN strategy_runs r ON r.id=x.run_id AND r.principal=x.principal
            WHERE x.principal=? AND x.strategy_id=? AND r.action IN ('evolve','apply')
            ORDER BY r.created_at DESC, r.rowid DESC
            """,
            (principal, strategy_id),
        )

    def event_fingerprint(self, principal, identifier) -> Record | None:
        return self._one(
            "SELECT fingerprint FROM strategy_events WHERE principal=? AND id=?",
            (principal, identifier),
        )

    def owners(self) -> list[Record]:
        return self._all(
            "SELECT DISTINCT principal FROM strategy_documents WHERE collection='strategies'",
        )

    def interrupt_runs(self, updated_at) -> int:
        return self._write(
            """
            UPDATE strategy_runs
            SET status='interrupted', error='产品重启中断本次计算，请核对后明确重试', updated_at=?
            WHERE status='running'
            """,
            (updated_at,),
        )

    def interrupt_previews(self) -> int:
        return self._write("UPDATE strategy_previews SET status='interrupted' WHERE status='running'")

    def subjects(self, run_id, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT strategy_id
            FROM strategy_run_subjects
            WHERE run_id=? AND principal=?
            ORDER BY strategy_id
            """,
            (run_id, principal),
        )

    def prepared(self, principal, session, request_key) -> Record | None:
        return self._one(
            "SELECT * FROM strategy_previews WHERE principal=? AND session=? AND request_key=?",
            (principal, session, request_key),
        )

    def add_preview(
        self, *, identifier, principal, session, request_key, fingerprint, action, payload, state_version,
        expires_at, status, result,
    ) -> int:
        return self._write(
            """
            INSERT INTO strategy_previews (id, principal, session, request_key, fingerprint, action, payload,
            state_version, expires_at, status, result)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                identifier, principal, session, request_key, fingerprint, action, payload,
                state_version, expires_at, status, result,
            ),
        )

    def preview(self, identifier) -> Record | None:
        return self._one("SELECT * FROM strategy_previews WHERE id=?", (identifier,))

    def owned_preview(self, preview_id, principal, session) -> Record | None:
        return self._one(
            "SELECT * FROM strategy_previews WHERE id=? AND principal=? AND session=?",
            (preview_id, principal, session),
        )

    def start_preview(self, identifier) -> int:
        return self._write("UPDATE strategy_previews SET status='running' WHERE id=?", (identifier,))

    def create_run(
        self, *, identifier, principal, strategy_id, request_key, action, status, created_at, updated_at,
        source_version, result, error,
    ) -> int:
        return self._write(
            """
            INSERT INTO strategy_runs(id, principal, strategy_id, request_key, action, status, created_at,
            updated_at, source_version, result, error)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                identifier, principal, strategy_id, request_key, action, status, created_at,
                updated_at, source_version, result, error,
            ),
        )

    def owned_run(self, run_id, principal) -> Record | None:
        return self._one("SELECT * FROM strategy_runs WHERE id=? AND principal=?", (run_id, principal))

    def cancel_run(self, updated_at, identifier) -> int:
        return self._write(
            """
            UPDATE strategy_runs
            SET status='cancelled', error='用户停止本次计算；迟到结果不会写入策略', updated_at=?
            WHERE id=?
            """,
            (updated_at, identifier),
        )

    def execution_result(self, principal, execution_id, strategy_id) -> Record | None:
        return self._one(
            """
            SELECT id, action, result
            FROM strategy_runs
            WHERE principal=? AND execution_id=? AND strategy_id=? AND action IN ('backtest','shadow') AND
            status IN ('completed','skipped')
            """,
            (principal, execution_id, strategy_id),
        )

    def exists(self, principal) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM strategy_documents
            WHERE principal=? AND collection='shadow_equity'
            LIMIT 1
            """,
            (principal,),
        )

    def completed_runs(self, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT id, result, action
            FROM strategy_runs
            WHERE principal=? AND status='completed' AND action IN
            ('backtest','shadow','evolve','apply','events','recall')
            """,
            (principal,),
        )

    def local_results(self, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT id, strategy_id, result
            FROM strategy_runs
            WHERE principal=? AND action='shadow' AND status='completed' AND result IS NOT NULL
            ORDER BY rowid DESC
            """,
            (principal,),
        )

    def entries(self, principal, collection) -> Iterator[Record]:
        return self._rows(
            """
            SELECT id, document
            FROM strategy_documents
            WHERE principal=? AND collection=?
            ORDER BY id
            """,
            (principal, collection),
        )

    def document(self, principal, collection, identifier) -> Record | None:
        return self._one(
            """
            SELECT document
            FROM strategy_documents
            WHERE principal=? AND collection=? AND id=?
            """,
            (principal, collection, identifier),
        )

    def save_document(self, principal, collection, identifier, document) -> int:
        return self._write(
            """
            INSERT INTO strategy_documents (principal, collection, id, document)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(principal, collection, id) DO UPDATE
            SET document=excluded.document
            """,
            (principal, collection, identifier, document),
        )

    def delete_document(self, principal, collection, identifier) -> int:
        return self._write(
            "DELETE FROM strategy_documents WHERE principal=? AND collection=? AND id=?",
            (principal, collection, identifier),
        )

    def snapshot(self, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT collection, id, document
            FROM strategy_documents
            WHERE principal=? AND collection NOT IN ('evolution_previews')
            ORDER BY collection, id
            """,
            (principal,),
        )

    def run_status(self, identifier, principal) -> Record | None:
        return self._one(
            "SELECT status FROM strategy_runs WHERE id=? AND principal=?",
            (identifier, principal),
        )

    def archives(self, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT document
            FROM strategy_documents
            WHERE principal=? AND collection='shadows' AND id GLOB 'archive:*'
            """,
            (principal,),
        )

    def archive_ids(self, principal, meta_id, trades_id, position_pattern) -> list[Record]:
        return self._all(
            """
            SELECT id
            FROM strategy_documents
            WHERE principal=? AND collection='shadows' AND (id IN (?, ?) OR id GLOB ?)
            """,
            (principal, meta_id, trades_id, position_pattern),
        )

    def execution_id(self, identifier, principal) -> Record | None:
        return self._one(
            "SELECT execution_id FROM strategy_runs WHERE id=? AND principal=?",
            (identifier, principal),
        )

    def ensure_subject(self, run_id, principal, strategy_id) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO strategy_run_subjects (run_id, principal, strategy_id)
            VALUES (?, ?, ?)
            """,
            (run_id, principal, strategy_id),
        )

    def add_evidence(self, identifier, principal, run_id, document) -> int:
        return self._write(
            """
            INSERT INTO strategy_run_evidence (id, principal, run_id, document)
            VALUES (?, ?, ?, ?)
            """,
            (identifier, principal, run_id, document),
        )

    def finish_run(self, status, result, updated_at, identifier) -> int:
        return self._write(
            "UPDATE strategy_runs SET status=?,result=?,updated_at=? WHERE id=?",
            (status, result, updated_at, identifier),
        )

    def commit_preview(self, result, identifier) -> int:
        return self._write(
            "UPDATE strategy_previews SET status='committed',result=? WHERE id=?",
            (result, identifier),
        )

    def fail_run(self, error, updated_at, identifier) -> int:
        return self._write(
            "UPDATE strategy_runs SET status='failed',error=?,updated_at=? WHERE id=?",
            (error, updated_at, identifier),
        )

    def fail_preview(self, result, identifier) -> int:
        return self._write(
            "UPDATE strategy_previews SET status='failed',result=? WHERE id=?",
            (result, identifier),
        )

    def all_versions(self, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT collection, id, document
            FROM strategy_documents
            WHERE principal=?
            ORDER BY collection, id
            """,
            (principal,),
        )

    def imported_definitions(self, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT id, document
            FROM strategy_documents
            WHERE principal=? AND collection='strategies'
            """,
            (principal,),
        )

    def import_strategy(self, principal, identifier, document) -> int:
        return self._write(
            """
            INSERT INTO strategy_documents (principal, collection, id, document)
            VALUES (?,'strategies', ?, ?)
            ON CONFLICT(principal, collection, id) DO UPDATE
            SET document=excluded.document
            """,
            (principal, identifier, document),
        )

    def cancel_bound(self, mandate_id: str, now: float) -> int:
        return self._write(
            """UPDATE strategy_runs SET status='cancelled', error='计划已停止或改约，未写入迟到结果',
               updated_at=? WHERE status='running' AND execution_id IN
               (SELECT execution_id FROM execution_jobs WHERE mandate_id=?)""",
            (now, mandate_id),
        )

    def runs(self, principal: str, strategy_id: str | None, request_key: str | None) -> list[Record]:
        sql = "SELECT * FROM strategy_runs WHERE principal=?"
        params = [principal]
        if strategy_id is not None:
            sql += """ AND EXISTS (SELECT 1 FROM strategy_run_subjects x
                WHERE x.run_id=strategy_runs.id AND x.principal=strategy_runs.principal AND x.strategy_id=?)"""
            params.append(strategy_id)
        if request_key is not None:
            sql += " AND request_key=?"
            params.append(request_key)
        return self._all(sql + " ORDER BY created_at DESC, id DESC LIMIT 30", params)
