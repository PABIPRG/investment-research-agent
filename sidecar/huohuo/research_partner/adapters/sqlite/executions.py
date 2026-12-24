"""执行台账的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator
from contextlib import AbstractContextManager, closing

from ...repositories.records import Record
from .base import SQLiteQueries


class Executions(SQLiteQueries):
    def has_evidence(self, attempt_id) -> Record | None:
        return self._one(
            "SELECT 1 FROM evidence WHERE attempt_id=?",
            (attempt_id,),
        )

    def submitted_model(self, execution_id) -> Record | None:
        return self._one(
            "SELECT 1 FROM events WHERE execution_id=? AND kind='model.submission_reserved'",
            (execution_id,),
        )

    def verified_result(self, principal, execution_id, attempt_id) -> Record | None:
        return self._one(
            """
            SELECT x.result
            FROM executions x
            JOIN attempts a ON a.execution_id=x.id AND a.id=x.current_attempt
            WHERE x.principal=? AND x.id=? AND a.id=? AND x.status='succeeded' AND a.status='succeeded'
            """,
            (principal, execution_id, attempt_id),
        )

    def attempt_owner(self, identifier) -> Record | None:
        return self._one("SELECT execution_id FROM attempts WHERE id=?", (identifier,))

    def using_connection(self, principal, connection_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT DISTINCT e.id, e.revision
            FROM data_source_uses u
            JOIN attempts a ON a.id=u.session
            JOIN executions e ON e.id=a.execution_id
            LEFT JOIN execution_jobs j ON j.execution_id=e.id
            WHERE u.principal=? AND u.connection_id=? AND u.kind='attempt' AND e.principal=u.principal AND
            e.status IN ('queued','running') AND e.current_attempt=a.id AND j.execution_id IS NULL
            """,
            (principal, connection_id),
        )

    def has_proof(self, evidence_ids, attempt_id, ticker, reference_price) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM evidence e
            JOIN json_each(?) ids ON ids.value=e.id
            JOIN json_each(e.document,'$.values.items') item
            WHERE e.attempt_id=? AND json_extract(item.value,'$.code')=? AND
            json_extract(item.value,'$.price')=? AND json_extract(item.value,'$.units.price')='CNY/share'
            """,
            (evidence_ids, attempt_id, ticker, reference_price),
        )

    def admitted_research(self, evidence_id, principal) -> Record | None:
        return self._one(
            """
            SELECT e.document, e.attempt_id, a.execution_id, x.scope, x.result AS execution_result
            FROM evidence e
            JOIN attempts a ON a.id=e.attempt_id
            JOIN executions x ON x.id=a.execution_id
            WHERE e.id=? AND x.principal=? AND x.status='succeeded' AND a.status='succeeded' AND
            x.current_attempt=a.id AND EXISTS (SELECT 1
            FROM json_each(x.result,'$.evidence_ids')
            WHERE value=e.id)
            """,
            (evidence_id, principal),
        )

    def append_event(self, execution_id, kind, data, created_at) -> int:
        return self._write(
            "INSERT INTO events(execution_id,kind,data,created_at) VALUES(?,?,?,?)",
            (execution_id, kind, data, created_at),
        )

    def owned(self, execution_id, principal) -> Record | None:
        return self._one("SELECT * FROM executions WHERE id=? AND principal=?", (execution_id, principal))

    def requested(self, execution_id) -> Record | None:
        return self._one(
            "SELECT 1 FROM events WHERE execution_id=? AND kind='research.requested'",
            (execution_id,),
        )

    def by_key(self, principal, request_key) -> Record | None:
        return self._one(
            "SELECT * FROM executions WHERE principal=? AND request_key=?",
            (principal, request_key),
        )

    def create(
        self, *, identifier, principal, request_key, fingerprint, scope, question, status, created_at,
        updated_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO executions(id, principal, request_key, fingerprint, scope, question, status, revision,
            created_at, updated_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
            """,
            (
                identifier, principal, request_key, fingerprint, scope, question, status,
                created_at, updated_at,
            ),
        )

    def _research_filter(self, once):
        where = "principal=? AND COALESCE(json_extract(scope,'$.kind'),'research')!='strategy'"
        # Standalone execution stores may not yet include the mandate tables.
        if once and self._one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_jobs'"):
            where += " AND NOT EXISTS (SELECT 1 FROM execution_jobs x WHERE x.execution_id=executions.id)"
        return where

    def page_anchor(self, principal, identifier, *, once=False) -> Record | None:
        return self._one(
            "SELECT created_at, id FROM executions WHERE " + self._research_filter(once) + " AND id=?",
            (principal, identifier),
        )

    def events(self, execution_id) -> Iterator[Record]:
        return self._rows("SELECT * FROM events WHERE execution_id=? ORDER BY seq", (execution_id,))

    def command(self, principal, key) -> Record | None:
        return self._one("SELECT * FROM commands WHERE principal=? AND key=?", (principal, key))

    def end_attempt(self, status, identifier) -> int:
        return self._write(
            "UPDATE attempts SET status=? WHERE id=? AND status='running'",
            (status, identifier),
        )

    def change_status(self, status, updated_at, execution_id) -> int:
        return self._write(
            """
            UPDATE executions
            SET status=?, revision=revision+1, current_attempt=NULL, result=NULL, updated_at=?
            WHERE id=?
            """,
            (status, updated_at, execution_id),
        )

    def save_command(self, principal, key, fingerprint, receipt) -> int:
        return self._write(
            "INSERT INTO commands (principal, key, fingerprint, receipt) VALUES (?,?,?,?)",
            (principal, key, fingerprint, receipt),
        )

    def start_attempt(
        self, *, identifier, execution_id, worker, fence, token_hash, lease_until, started_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO attempts(id, execution_id, worker, fence, token_hash, status, lease_until, started_at)
            VALUES(?, ?, ?, ?, ?,'running', ?, ?)
            """,
            (identifier, execution_id, worker, fence, token_hash, lease_until, started_at),
        )

    def run(self, fence, current_attempt, updated_at, identifier) -> int:
        return self._write(
            """
            UPDATE executions
            SET status='running', revision=revision+1, fence=?, current_attempt=?, updated_at=?
            WHERE id=?
            """,
            (fence, current_attempt, updated_at, identifier),
        )

    def attempt(self, attempt_id) -> Record | None:
        return self._one("SELECT * FROM attempts WHERE id=?", (attempt_id,))

    def find(self, execution_id) -> Record | None:
        return self._one("SELECT * FROM executions WHERE id=?", (execution_id,))

    def renew(self, lease_until, attempt_id) -> int:
        return self._write("UPDATE attempts SET lease_until=? WHERE id=?", (lease_until, attempt_id))

    def record_runtime(self, runtime_receipt, attempt_id) -> int:
        return self._write("UPDATE attempts SET runtime_receipt=? WHERE id=?", (runtime_receipt, attempt_id))

    def add_evidence(self, identifier, attempt_id, document, created_at) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO evidence (id, attempt_id, document, created_at)
            VALUES (?, ?, ?, ?)
            """,
            (identifier, attempt_id, document, created_at),
        )

    def documents(self, execution_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT e.*, a.status AS attempt_status
            FROM evidence e
            JOIN attempts a ON a.id=e.attempt_id
            WHERE a.execution_id=?
            ORDER BY e.created_at, e.id
            """,
            (execution_id,),
        )

    def document(self, evidence_id, attempt_id) -> Record | None:
        return self._one(
            "SELECT document FROM evidence WHERE id=? AND attempt_id=?",
            (evidence_id, attempt_id),
        )

    def finish(self, status, result, updated_at, identifier) -> int:
        return self._write(
            """
            UPDATE executions
            SET status=?, result=?, revision=revision+1, updated_at=?
            WHERE id=?
            """,
            (status, result, updated_at, identifier),
        )

    def finish_attempt(self, status, result_hash, attempt_id) -> int:
        return self._write(
            "UPDATE attempts SET status=?,result_hash=? WHERE id=?",
            (status, result_hash, attempt_id),
        )

    def save_result_receipt(self, result_receipt, attempt_id) -> int:
        return self._write("UPDATE attempts SET result_receipt=? WHERE id=?", (result_receipt, attempt_id))

    def enqueue_result(self, attempt_id, result_hash, result) -> int:
        return self._write(
            "INSERT INTO result_outbox(attempt_id,result_hash,result) VALUES(?,?,?)",
            (attempt_id, result_hash, result),
        )

    def cancel_attempts(self, execution_id) -> int:
        return self._write(
            "UPDATE attempts SET status='cancelled' WHERE execution_id=? AND status='running'",
            (execution_id,),
        )

    def cancel(self, updated_at, execution_id) -> int:
        return self._write(
            """
            UPDATE executions
            SET status='cancelled', revision=revision+1, updated_at=?
            WHERE id=?
            """,
            (updated_at, execution_id),
        )

    def expired(self, now, abandoned) -> list[Record]:
        return self._all(
            """
            SELECT e.id, a.id AS attempt_id
            FROM executions e
            JOIN attempts a ON a.id=e.current_attempt
            WHERE e.status='running' AND (a.lease_until<=? OR ?)
            """,
            (now, abandoned),
        )

    def interrupt(self, updated_at, identifier) -> int:
        return self._write(
            """
            UPDATE executions
            SET status='interrupted', revision=revision+1, updated_at=?
            WHERE id=?
            """,
            (updated_at, identifier),
        )

    def interrupt_attempt(self, attempt_id) -> int:
        return self._write("UPDATE attempts SET status='interrupted' WHERE id=?", (attempt_id,))

    def save_interruption(self, result, identifier) -> int:
        return self._write("UPDATE executions SET result=? WHERE id=?", (result, identifier))

    def enqueue_interruption(self, attempt_id, result_hash, result) -> int:
        return self._write(
            "INSERT OR IGNORE INTO result_outbox(attempt_id,result_hash,result) VALUES(?,?,?)",
            (attempt_id, result_hash, result),
        )

    def cancel_bound_attempts(self, mandate_id) -> int:
        return self._write(
            """
            UPDATE attempts
            SET status='cancelled'
            WHERE status='running' AND execution_id IN (SELECT execution_id
            FROM execution_jobs
            WHERE mandate_id=?)
            """,
            (mandate_id,),
        )

    def cancel_collection(self, mandate_id) -> int:
        return self._write(
            """
            UPDATE executions
            SET status='cancelled', revision=revision+1
            WHERE status IN ('queued','running') AND id IN (SELECT execution_id
            FROM execution_jobs
            WHERE mandate_id=?)
            """,
            (mandate_id,),
        )

    def brief_documents(self, attempt_id, evidence_ids) -> Iterator[Record]:
        return self._rows(
            """
            SELECT document
            FROM evidence
            WHERE attempt_id=? AND id IN (SELECT value
            FROM json_each(?))
            """,
            (attempt_id, evidence_ids),
        )

    def brief_summary(self, attempt_id) -> Record | None:
        return self._one(
            """
            SELECT document
            FROM evidence
            WHERE attempt_id=? AND json_extract(document,'$.status')!='ok'
            ORDER BY created_at DESC, id DESC
            LIMIT 1
            """,
            (attempt_id,),
        )

    def request_sequence(self, execution_id) -> Record | None:
        return self._one(
            "SELECT seq FROM events WHERE execution_id=? AND kind='research.requested'",
            (execution_id,),
        )

    def model_sequence(self, execution_id) -> Record | None:
        return self._one(
            """
            SELECT seq
            FROM events
            WHERE execution_id=? AND kind='model.submission_reserved'
            ORDER BY seq DESC
            LIMIT 1
            """,
            (execution_id,),
        )

    def execution_sequence(self, execution_id) -> Record | None:
        return self._one(
            """
            SELECT seq
            FROM events
            WHERE execution_id=? AND kind='execution.retry'
            ORDER BY seq DESC
            LIMIT 1
            """,
            (execution_id,),
        )

    def recent(self, principal: str, status: str | None, anchor: Record | None, limit: int, *, once=False) -> list[Record]:
        where = self._research_filter(once)
        args = [principal]
        if status is not None:
            where += " AND status=?"
            args.append(status)
        if anchor is not None:
            where += " AND (created_at, id) < (?, ?)"
            args.extend([anchor["created_at"], anchor["id"]])
        return self._all(
            f"SELECT * FROM executions WHERE {where} ORDER BY created_at DESC, id DESC LIMIT ?",
            (*args, limit),
        )

    @staticmethod
    def _session_filter(windows, open_at):
        # Only filter condition monitors. Keep unrelated tasks eligible, including scheduled jobs.
        intervals = ' '.join('WHEN ? THEN ?' for _ in windows)
        blocked = f"""EXISTS (
            SELECT 1 FROM tracking_dependencies d
            JOIN source_checks c ON c.scope_key=d.scope_key AND c.principal=executions.principal
            WHERE d.mandate_id=x.mandate_id AND d.revision=x.revision AND d.active=1
              AND (c.status!='ok' OR ?-c.checked_at >= CASE json_extract(r.scope_json,'$.operation') {intervals} END)
        )""" if open_at is not None else '1'
        values = (open_at, *(v for pair in windows.items() for v in pair)) if open_at is not None else ()
        placeholders = ','.join('?' for _ in windows)
        return (f""" AND NOT EXISTS (
            SELECT 1 FROM execution_jobs x
            JOIN mandate_revisions r ON r.mandate_id=x.mandate_id AND r.revision=x.revision
            WHERE x.execution_id=executions.id
              AND json_extract(r.scope_json,'$.operation') IN ({placeholders})
              AND COALESCE(json_extract(r.contact_policy_json,'$.mode'),'condition')='condition'
              AND {blocked}
        )""", (*windows, *values))

    def queued(
        self, lane: str, principal: str | None, execution_id: str | None,
        *, intervals: dict[str, int] | None = None, open_at: float | None = None,
    ) -> AbstractContextManager[Iterator[Record]]:
        filters = ["status='queued'"]
        args = []
        order = "created_at, id"
        if lane == "research":
            clause = "COALESCE(json_extract(scope,'$.kind'),'research') != 'strategy'"
            if intervals:
                session, values = self._session_filter(intervals, open_at)
                clause += session
                args.extend(values)
            filters.append(clause)
        else:
            filters.append("json_extract(scope,'$.kind')='strategy'")
            if lane == "strategy_compute":
                filters.append("json_extract(scope,'$.action')!='candidate'")
            elif lane == "strategy_candidate":
                filters.append("json_extract(scope,'$.action')='candidate'")
            # 策略计算共享版本，同一用户串行执行。
            filters.append("""NOT EXISTS (
                SELECT 1 FROM executions busy WHERE busy.principal=executions.principal
                AND busy.status='running' AND json_extract(busy.scope,'$.kind')='strategy')""")
            order = """date(created_at,'unixepoch'), CASE json_extract(scope,'$.action')
                WHEN 'events' THEN 0 WHEN 'backtest' THEN 1 WHEN 'shadow' THEN 2
                WHEN 'recall' THEN 3 WHEN 'evolve' THEN 4 ELSE 5 END, created_at, id"""
        if principal is not None:
            filters.append("principal=?")
            args.append(principal)
        if execution_id is not None:
            filters.append("id=?")
            args.append(execution_id)
        where = " AND ".join(filters)
        return closing(self._rows(f"SELECT * FROM executions WHERE {where} ORDER BY {order}", args))

    def cancel_bound(self, mandate_id: str, now: float) -> int:
        return self._write(
            """UPDATE executions SET status='cancelled', revision=revision+1, updated_at=?
               WHERE status IN ('queued','running') AND id IN
               (SELECT execution_id FROM execution_jobs WHERE mandate_id=?)""",
            (now, mandate_id),
        )
