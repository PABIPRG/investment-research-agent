"""研究调度的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator

from ...repositories.records import Record
from .base import SQLiteQueries


_FAILURE = """
    SELECT e.id, e.status, e.updated_at, json_extract(e.result, '$.failure_code') AS failure_code,
           x.job_id, x.revision AS mandate_revision, x.generation, j.action
    FROM execution_jobs x JOIN executions e ON e.id=x.execution_id
    JOIN research_jobs j ON j.job_id=x.job_id WHERE x.mandate_id=?
"""


class Jobs(SQLiteQueries):
    def paired_quote(self, execution_id, principal, scope_key) -> Record | None:
        return self._one(
            """
            SELECT b.job_id,q.trigger_event_id,r.contact_policy_json,
                COALESCE(json_extract(q.checkpoint_json,'$.intraday_quote'),v.document) AS document
            FROM execution_jobs x JOIN research_jobs b ON b.job_id=x.job_id
            JOIN mandate_revisions r ON r.mandate_id=x.mandate_id AND r.revision=x.revision
            JOIN research_jobs q ON q.mandate_id=x.mandate_id AND q.mandate_revision=x.revision
            JOIN source_versions v ON v.event_id=q.trigger_event_id
            WHERE x.execution_id=? AND b.action='baseline_review' AND x.generation=b.cancel_generation
              AND q.action='event_review' AND q.status='pending'
              AND json_extract(q.checkpoint_json,'$.initial_job')=b.job_id
              AND v.principal=? AND v.scope_key=?
            """,
            (execution_id, principal, scope_key),
        )

    def cover_review(self, execution_id, job_id) -> int:
        return self._write(
            """
            UPDATE research_jobs SET status='cancelled',
            checkpoint_json=json_set(checkpoint_json, '$.covered_by', ?)
            WHERE job_id=?
            """,
            (execution_id, job_id),
        )

    def link_initial(self, initial_job_id, job_id) -> int:
        return self._write(
            """
            UPDATE research_jobs SET checkpoint_json=json_set(checkpoint_json, '$.initial_job', ?)
            WHERE job_id=?
            """,
            (initial_job_id, job_id),
        )

    def initial_review(self, dedupe_key, mandate_id, revision, generation) -> Record | None:
        return self._one(
            """
            SELECT j.job_id,j.status,j.checkpoint_json,e.id,e.status AS execution_status,
                e.current_attempt,e.result,r.stale
            FROM research_jobs j LEFT JOIN execution_jobs x ON x.job_id=j.job_id
            LEFT JOIN executions e ON e.id=x.execution_id
            LEFT JOIN research_job_results r ON r.job_id=j.job_id AND r.run_id=e.current_attempt
            WHERE j.dedupe_key=? AND j.action='baseline_review' AND j.mandate_id=? AND j.mandate_revision=?
              AND (x.job_id IS NULL OR x.generation=?)
            """,
            (dedupe_key, mandate_id, revision, generation),
        )

    def paired_reviews(self, mandate_id, revision, job_id, initial_job_id) -> list[Record]:
        return self._all(
            """
            SELECT status,trigger_event_id FROM research_jobs
            WHERE mandate_id=? AND mandate_revision=? AND action='event_review'
              AND job_id!=? AND json_extract(checkpoint_json,'$.initial_job')=?
            """,
            (mandate_id, revision, job_id, initial_job_id),
        )

    def mark_superseded(self, event_id, job_id) -> int:
        return self._write(
            """
            UPDATE research_jobs SET checkpoint_json=json_set(checkpoint_json,
            '$.superseded_by_quote', ?) WHERE job_id=?
            """,
            (event_id, job_id),
        )

    def bind_initial_quote(self, event_id, document, job_id) -> int:
        return self._write(
            """
            UPDATE research_jobs SET checkpoint_json=json_set(checkpoint_json,
            '$.initial_quote_event', ?, '$.intraday_quote', json(?)) WHERE job_id=?
            """,
            (event_id, document, job_id),
        )

    def awaiting_creation(self, mandate_id, revision) -> Record | None:
        return self._one(
            """
            WITH awaiting AS (
                SELECT aggregate_id,event_type,payload_json FROM event_outbox WHERE status='pending'
                UNION ALL
                SELECT o.aggregate_id,o.event_type,o.payload_json FROM event_inbox i
                JOIN event_outbox o ON o.outbox_id=i.event_id WHERE i.status='pending'
            ) SELECT 1 FROM awaiting WHERE aggregate_id=? AND json_extract(payload_json,'$.revision')=?
              AND event_type IN ('mandate.created','mandate.requirements_completed','mandate.resumed')
              LIMIT 1
            """,
            (mandate_id, revision),
        )

    def supersede_quote(self, job_id) -> int:
        return self._write(
            """
            UPDATE research_jobs SET status='cancelled',last_error='已由新报价接替'
            WHERE job_id=?
            """,
            (job_id,),
        )

    def refresh_quote(self, document, job_id) -> int:
        return self._write(
            """
            UPDATE research_jobs SET checkpoint_json=json_set(checkpoint_json,
            '$.intraday_quote',json(?)) WHERE job_id=?
            """,
            (document, job_id),
        )

    def waiting_quotes(self, principal, scope_key) -> list[Record]:
        return self._all(
            """
            SELECT j.job_id,j.trigger_event_id,e.id,
            COALESCE(json_extract(j.checkpoint_json,'$.intraday_quote'),v.document) AS document
            FROM source_versions v JOIN research_jobs j ON j.trigger_event_id=v.event_id
            JOIN mandates m ON m.mandate_id=j.mandate_id
            LEFT JOIN execution_jobs x ON x.job_id=j.job_id LEFT JOIN executions e ON e.id=x.execution_id
            WHERE v.principal=? AND v.scope_key=? AND m.principal_id=v.principal
              AND j.status IN ('pending','running')
              AND m.status='tracking' AND m.current_revision=j.mandate_revision AND j.action='event_review'
              AND ((j.status='pending' AND x.job_id IS NULL) OR (j.status='running' AND e.status='queued'))
            """,
            (principal, scope_key),
        )

    def forget_unstarted_quote(self, execution_id) -> int:
        return self._write(
            """
            UPDATE research_jobs SET checkpoint_json=json_remove(checkpoint_json,
            '$.initial_quote_event','$.intraday_quote') WHERE action='baseline_review'
            AND job_id IN (SELECT job_id FROM execution_jobs WHERE execution_id=?)
            """,
            (execution_id,),
        )

    def revision_for_execution(self, execution_id) -> Record | None:
        return self._one(
            """
            SELECT r.scope_json,r.contact_policy_json FROM execution_jobs x
            JOIN mandate_revisions r ON r.mandate_id=x.mandate_id AND r.revision=x.revision
            WHERE x.execution_id=?
            """,
            (execution_id,),
        )

    def cancel(self, job_id) -> int:
        return self._write("UPDATE research_jobs SET status='cancelled' WHERE job_id=?", (job_id,))

    def bind_sources(self, job_id, principal, target, scope_key) -> int:
        return self._write(
            """
            INSERT INTO data_source_job_bindings (job_id, principal, target, scope_key)
            VALUES (?, ?, ?, ?)
            """,
            (job_id, principal, target, scope_key),
        )

    def execution_binding(self, execution_id) -> Record | None:
        return self._one(
            """
            SELECT x.*, j.trigger_event_id, j.action, b.principal, b.target, b.scope_key
            FROM execution_jobs x
            JOIN research_jobs j USING(job_id)
            LEFT JOIN data_source_job_bindings b USING(job_id)
            WHERE x.execution_id=?
            """,
            (execution_id,),
        )

    def comparison_binding(self, execution_id) -> Record | None:
        return self._one(
            """
            SELECT b.principal, b.target, b.scope_key, j.action
            FROM data_source_job_bindings b
            JOIN execution_jobs x USING(job_id)
            JOIN research_jobs j USING(job_id)
            WHERE x.execution_id=? AND b.target LIKE 'mandate/%'
            """,
            (execution_id,),
        )

    def has_successor(self, mandate_id) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM research_jobs j
            JOIN execution_jobs x USING(job_id)
            JOIN executions e ON e.id=x.execution_id
            WHERE j.mandate_id=? AND j.action='baseline_review' AND e.status='running'
            """,
            (mandate_id,),
        )

    def reminder_inputs(self, job_id) -> Record | None:
        return self._one(
            """
            SELECT m.principal_id, r.contact_policy_json, d.decision_id
            FROM research_jobs j
            JOIN mandates m USING(mandate_id)
            JOIN mandate_revisions r ON r.mandate_id=j.mandate_id AND r.revision=j.mandate_revision
            JOIN contact_decisions d ON d.job_id=j.job_id AND d.mandate_id=j.mandate_id AND
            d.mandate_revision=j.mandate_revision
            WHERE j.job_id=? AND j.action='due_reminder' AND NOT EXISTS (SELECT 1
            FROM execution_jobs
            WHERE job_id=j.job_id)
            """,
            (job_id,),
        )

    def bound_result(self, job_id) -> Record | None:
        return self._one(
            """
            SELECT x.execution_id, b.principal, e.result, e.current_attempt
            FROM data_source_job_bindings b
            JOIN execution_jobs x USING(job_id)
            JOIN executions e ON e.id=x.execution_id
            WHERE b.job_id=? AND b.principal=e.principal
            """,
            (job_id,),
        )

    def execution_job(self, execution_id) -> Record | None:
        return self._one("SELECT job_id FROM execution_jobs WHERE execution_id=?", (execution_id,))

    def mandate_activity(self, mandate_id, strategy_only, strategy_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT j.job_id, j.status, e.id, e.status, e.revision
            FROM research_jobs j
            LEFT JOIN execution_jobs x USING(job_id)
            LEFT JOIN executions e ON e.id=x.execution_id
            WHERE j.mandate_id=? AND j.status IN ('pending','running','waiting_data') AND (?=0 OR
            json_extract(j.checkpoint_json,'$.strategy_id')=?)
            ORDER BY j.job_id
            """,
            (mandate_id, strategy_only, strategy_id),
        )

    def plan_checkpoint(self, mandate_id, mandate_revision, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT j.checkpoint_json, j.action
            FROM research_jobs j
            JOIN execution_jobs x USING(job_id)
            JOIN executions e ON e.id=x.execution_id
            JOIN data_source_job_bindings b USING(job_id)
            WHERE j.mandate_id=? AND j.mandate_revision=? AND j.action IN
            ('strategy.backtest','strategy.shadow') AND b.principal=? AND e.status='queued'
            """,
            (mandate_id, mandate_revision, principal),
        )

    def member_executions(self, principal, target) -> Iterator[Record]:
        return self._rows(
            """
            SELECT e.id
            FROM data_source_job_bindings b
            JOIN execution_jobs x USING(job_id)
            JOIN executions e ON e.id=x.execution_id
            WHERE b.principal=? AND b.target=? AND e.status IN ('queued','running')
            """,
            (principal, target),
        )

    def has_execution(self, execution_id) -> Record | None:
        return self._one("SELECT 1 FROM execution_jobs WHERE execution_id=?", (execution_id,))

    def execution_for_mandate(self, job_id, mandate_id) -> Record | None:
        return self._one(
            "SELECT execution_id FROM execution_jobs WHERE job_id=? AND mandate_id=?",
            (job_id, mandate_id),
        )

    def guard(self, execution_id) -> Record | None:
        return self._one(
            """
            SELECT x.revision, x.generation, m.current_revision, m.status, g.generation AS current_generation
            FROM execution_jobs x
            JOIN mandates m USING(mandate_id)
            JOIN mandate_generation g USING(mandate_id)
            WHERE x.execution_id=?
            """,
            (execution_id,),
        )

    def cancel_execution(self, last_error, execution_id) -> int:
        return self._write(
            """
            UPDATE research_jobs
            SET status='cancelled', last_error=?
            WHERE job_id IN (SELECT job_id
            FROM execution_jobs
            WHERE execution_id=?)
            """,
            (last_error, execution_id),
        )

    def cancel_mandate(self, mandate_id) -> int:
        return self._write(
            """
            UPDATE research_jobs
            SET status='cancelled'
            WHERE mandate_id=? AND status IN ('pending','running','waiting_data')
            """,
            (mandate_id,),
        )

    def execution_scope(self, execution_id) -> Record | None:
        return self._one(
            """
            SELECT e.scope
            FROM execution_jobs x
            JOIN executions e ON e.id=x.execution_id
            WHERE x.execution_id=?
            """,
            (execution_id,),
        )

    def ready(self, next_run_at) -> list[Record]:
        return self._all(
            """
            SELECT j.*, m.principal_id, m.status AS mandate_status, m.current_revision, g.generation,
            r.scope_json, r.goal
            FROM research_jobs j
            JOIN mandates m USING(mandate_id)
            JOIN mandate_generation g USING(mandate_id)
            JOIN mandate_revisions r ON r.mandate_id=j.mandate_id AND r.revision=j.mandate_revision
            LEFT JOIN execution_jobs x ON x.job_id=j.job_id
            WHERE j.status='pending' AND x.job_id IS NULL AND j.next_run_at<=?
            ORDER BY j.priority DESC, j.next_run_at, j.job_id
            """,
            (next_run_at,),
        )

    def defer(self, next_run_at, job_id) -> int:
        return self._write("UPDATE research_jobs SET next_run_at=? WHERE job_id=?", (next_run_at, job_id))

    def bind_execution(self, execution_id, job_id, mandate_id, revision, generation, fact_version) -> int:
        return self._write(
            """
            INSERT INTO execution_jobs (execution_id, job_id, mandate_id, revision, generation, fact_version)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (execution_id, job_id, mandate_id, revision, generation, fact_version),
        )

    def start(self, cancel_generation, job_id) -> int:
        return self._write(
            "UPDATE research_jobs SET status='running',cancel_generation=? WHERE job_id=?",
            (cancel_generation, job_id),
        )

    def save_result(
        self, *, result_id, job_id, run_id, outcome, structured_result_json, evidence_batch_id, gaps_json,
        change_summary, contact_suggestion_json, stale, received_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO research_job_results (result_id, job_id, run_id, outcome, structured_result_json,
            evidence_batch_id, gaps_json, change_summary, contact_suggestion_json, stale, received_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                result_id, job_id, run_id, outcome, structured_result_json, evidence_batch_id,
                gaps_json, change_summary, contact_suggestion_json, stale, received_at,
            ),
        )

    def complete(self, updated_at, job_id) -> int:
        return self._write(
            "UPDATE research_jobs SET status='completed',updated_at=? WHERE job_id=?",
            (updated_at, job_id),
        )

    def pending_results(self) -> list[Record]:
        return self._all(
            """
            SELECT o.*, a.execution_id, x.job_id, x.mandate_id, x.revision, x.generation, m.current_revision,
            m.status, g.generation AS current_generation
            FROM result_outbox o
            JOIN attempts a ON a.id=o.attempt_id
            JOIN execution_jobs x ON x.execution_id=a.execution_id
            JOIN mandates m ON m.mandate_id=x.mandate_id
            JOIN mandate_generation g ON g.mandate_id=x.mandate_id
            WHERE o.received=0
            """,
        )

    def acknowledge(self, receipt, attempt_id) -> int:
        return self._write(
            "UPDATE result_outbox SET received=1,receipt=? WHERE attempt_id=?",
            (receipt, attempt_id),
        )

    def cancel_running(self, job_id) -> int:
        return self._write(
            "UPDATE research_jobs SET status='cancelled' WHERE job_id=? AND status='running'",
            (job_id,),
        )

    def finish(self, status, updated_at, job_id) -> int:
        return self._write(
            "UPDATE research_jobs SET status=?,updated_at=? WHERE job_id=?",
            (status, updated_at, job_id),
        )

    def set_result(self, structured_result_json, result_id) -> int:
        return self._write(
            "UPDATE research_job_results SET structured_result_json=? WHERE result_id=?",
            (structured_result_json, result_id),
        )

    def results(self, job_id) -> list[Record]:
        return self._all("SELECT * FROM research_job_results WHERE job_id=?", (job_id,))

    def attempt_execution(self, identifier, job_id, mandate_id, revision) -> Record | None:
        return self._one(
            """
            SELECT a.execution_id
            FROM attempts a
            JOIN execution_jobs x ON x.execution_id=a.execution_id
            WHERE a.id=? AND a.status='succeeded' AND x.job_id=? AND x.mandate_id=? AND x.revision=?
            """,
            (identifier, job_id, mandate_id, revision),
        )

    def mandate_id(self, execution_id) -> Record | None:
        return self._one("SELECT mandate_id FROM execution_jobs WHERE execution_id=?", (execution_id,))

    def recovery_slot(self, outbox_id) -> Record | None:
        return self._one(
            """
            SELECT outbox_id, json_extract(payload_json, '$.expires_at') AS expires_at
            FROM event_outbox
            WHERE outbox_id=?
            """,
            (outbox_id,),
        )

    def deduplicated(self, dedupe_key) -> Record | None:
        return self._one("SELECT 1 FROM research_jobs WHERE dedupe_key=?", (dedupe_key,))

    def pending_actions(self, mandate_id, mandate_revision) -> list[Record]:
        return self._all(
            """
            SELECT action
            FROM research_jobs
            WHERE mandate_id=? AND mandate_revision=? AND status IN ('pending','running')
            """,
            (mandate_id, mandate_revision),
        )

    def pending(self, mandate_id) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM research_jobs
            WHERE mandate_id=? AND status IN ('pending','running')
            LIMIT 1
            """,
            (mandate_id,),
        )

    def binding(self, execution_id) -> Record | None:
        return self._one("SELECT * FROM execution_jobs WHERE execution_id=?", (execution_id,))

    def price_binding(self, execution_id, principal_id) -> Record | None:
        return self._one(
            """
            SELECT r.scope_json, r.contact_policy_json
            FROM execution_jobs x
            JOIN mandates m USING(mandate_id)
            JOIN mandate_revisions r ON r.mandate_id=x.mandate_id AND r.revision=x.revision
            WHERE x.execution_id=? AND m.principal_id=?
            """,
            (execution_id, principal_id),
        )

    def received_event(self, mandate_id, mandate_revision, trigger_event_id) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM research_jobs
            WHERE mandate_id=? AND mandate_revision=? AND trigger_event_id=?
            AND (status='completed' OR json_extract(checkpoint_json,'$.covered_by') IS NOT NULL)
            """,
            (mandate_id, mandate_revision, trigger_event_id),
        )

    def exists(self, job_id) -> Record | None:
        return self._one("SELECT job_id FROM research_jobs WHERE job_id=?", (job_id,))

    def unfinished_strategies(self) -> list[Record]:
        return self._all(
            """
            SELECT e.id, e.status, j.job_id, j.checkpoint_json
            FROM executions e
            JOIN execution_jobs x ON x.execution_id=e.id
            JOIN research_jobs j ON j.job_id=x.job_id
            WHERE json_extract(e.scope,'$.kind')='strategy' AND (e.status='queued' OR j.status IN
            ('pending','running') OR EXISTS(SELECT 1
            FROM strategy_runs sr
            WHERE sr.execution_id=e.id AND sr.status='running'))
            """,
        )

    def cancel_pending_strategy(self, job_id) -> int:
        return self._write(
            """
            UPDATE research_jobs
            SET status='cancelled', last_error='停机期间未开始的任务已合并到最新日程'
            WHERE job_id=?
            """,
            (job_id,),
        )

    def end_strategy(self, status, error, job_id) -> int:
        return self._write(
            "UPDATE research_jobs SET status=?,last_error=COALESCE(last_error,?) WHERE job_id=?",
            (status, error, job_id),
        )

    def claim_strategy(self, job_id) -> int:
        return self._write(
            """
            UPDATE research_jobs
            SET status='running', attempt_count=attempt_count+1
            WHERE job_id=?
            """,
            (job_id,),
        )

    def strategy_attempt(self, job_id, principal) -> Record | None:
        return self._one(
            """
            SELECT e.*, a.id AS attempt_id, a.started_at, a.token_hash, a.result_hash, a.result_receipt
            FROM execution_jobs x
            JOIN executions e ON e.id=x.execution_id
            JOIN attempts a ON a.id=e.current_attempt
            WHERE x.job_id=? AND e.principal=?
            """,
            (job_id, principal),
        )

    def strategy_tasks(self, principal, candidates) -> list[Record]:
        return self._all(
            """
            SELECT j.*, e.id AS execution_id, e.status AS execution_status, e.result, r.id AS run_id
            FROM research_jobs j
            JOIN execution_jobs x USING(job_id)
            JOIN executions e ON e.id=x.execution_id
            LEFT JOIN strategy_runs r ON r.execution_id=e.id
            WHERE e.principal=? AND json_extract(e.scope,'$.kind')='strategy' AND
            (j.action='strategy.candidate')=?
            ORDER BY j.created_at DESC, j.job_id
            LIMIT 30
            """,
            (principal, candidates),
        )

    def job_execution(self, job_id) -> Record | None:
        return self._one("SELECT execution_id FROM execution_jobs WHERE job_id=?", (job_id,))

    def batch_statuses(self, mandate_id, revision, day) -> list[Record]:
        return self._all(
            """
            SELECT e.status
            FROM executions e
            JOIN execution_jobs x ON x.execution_id=e.id
            JOIN research_jobs j USING(job_id)
            WHERE x.mandate_id=? AND x.revision=? AND json_extract(j.checkpoint_json,'$.day')=?
            """,
            (mandate_id, revision, day),
        )

    def save_strategy_result(
        self, *, result_id, job_id, run_id, outcome, structured_result_json, evidence_batch_id, gaps_json,
        change_summary, contact_suggestion_json, stale, received_at,
    ) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO research_job_results (result_id, job_id, run_id, outcome,
            structured_result_json, evidence_batch_id, gaps_json, change_summary, contact_suggestion_json,
            stale, received_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                result_id, job_id, run_id, outcome, structured_result_json, evidence_batch_id,
                gaps_json, change_summary, contact_suggestion_json, stale, received_at,
            ),
        )

    def finish_strategy(self, status, updated_at, last_error, job_id) -> int:
        return self._write(
            "UPDATE research_jobs SET status=?,updated_at=?,last_error=? WHERE job_id=?",
            (status, updated_at, last_error, job_id),
        )

    def execution_failure(self, mandate_id: str, execution_id: str) -> Record | None:
        return self._one(_FAILURE + " AND e.id=?", (mandate_id, execution_id))

    def latest_failure(self, mandate_id: str, revision: int, generation: int) -> Record | None:
        return self._one(
            _FAILURE + " AND x.revision=? AND x.generation=? ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1",
            (mandate_id, revision, generation),
        )
