"""通知与投递的 SQLite 读写。"""
from __future__ import annotations

import json
from collections.abc import Iterator, Sequence

from ...repositories.records import Record
from .base import SQLiteQueries


class Notifications(SQLiteQueries):
    def cancel_for_agreement(self, updated_at, principal, mandate_id) -> int:
        return self._write(
            """
            UPDATE notification_queue
            SET status='cancelled', detail='来源约定已变化', updated_at=?
            WHERE principal=? AND mandate_id=? AND status IN ('queued','retry','deferred')
            """,
            (updated_at, principal, mandate_id),
        )

    def decision_job(self, decision_id) -> Record | None:
        return self._one("SELECT job_id FROM contact_decisions WHERE decision_id=?", (decision_id,))

    def pending_for_mandate(self, principal, target) -> Iterator[Record]:
        return self._rows(
            """
            SELECT decision_id, channel, status, attempts
            FROM notification_queue
            WHERE principal=? AND (mandate_id=? OR json_extract(priority_detail,'$.strategy_id')=? OR
            (source_kind='strategy_signal' AND source_id IN ( SELECT id
            FROM strategy_signals
            WHERE principal=? AND strategy_id=?))) AND status IN ('queued','deferred','retry','in_flight')
            ORDER BY decision_id, channel
            """,
            (principal, target, target, principal, target),
        )

    def cancel_attention(self, updated_at, attention_id) -> int:
        return self._write(
            """
            UPDATE notification_queue
            SET status='cancelled', detail='事项已解决或提醒安排已变化', updated_at=?
            WHERE attention_id=? AND status IN ('queued','deferred','retry')
            """,
            (updated_at, attention_id),
        )

    def attention_queued(self, attention_id, channel) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM notification_queue
            WHERE attention_id=? AND channel=? AND status IN ('unknown','in_flight')
            """,
            (attention_id, channel),
        )

    def session_email_candidates(self, principal, session_id, config_revision, now) -> list[Record]:
        return self._all(
            """
            SELECT a.*, q.decision_id
            FROM notification_queue q
            JOIN notification_attention a ON a.id=q.attention_id AND a.principal=q.principal
            WHERE q.principal=? AND a.session_id=? AND a.source_kind='session' AND a.status='pending'
              AND q.source_kind='attention' AND q.channel='email' AND q.config_revision=? AND q.expires_at>?
              AND q.decision_id='attention:'||a.id||':'||a.round
              AND q.status IN ('queued','deferred','retry')
              AND (q.eligible_at<=? OR (q.attempts=0 AND q.status!='retry'))
            ORDER BY a.created_at, a.rowid
            """,
            (principal, session_id, config_revision, now, now),
        )

    def email_permit_rows(self, principal, permit_id) -> list[Record]:
        return self._all(
            """
            SELECT * FROM notification_queue
            WHERE principal=? AND channel='email' AND source_kind='attention' AND permit_id=?
            """,
            (principal, permit_id),
        )

    def enqueue_attention(
        self, *, decision_id, principal, source_id, mandate_id, revision, generation, channel, eligible_at,
        expires_at, updated_at, created_at, config_revision, attention_id, title, body,
    ) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO notification_queue(decision_id, principal, source_kind, source_id,
            mandate_id, revision, generation, channel, status, eligible_at, expires_at, updated_at, created_at,
            config_revision, priority, priority_version, attention_id, title, body)
            VALUES(?, ?,'attention', ?, ?, ?, ?, ?,'queued', ?, ?, ?, ?, ?, 90,'unified-v1', ?, ?, ?)
            """,
            (
                decision_id, principal, source_id, mandate_id, revision, generation, channel,
                eligible_at, expires_at, updated_at, created_at, config_revision,
                attention_id, title, body,
            ),
        )

    def requeue_attention(self, config_revision, updated_at, decision_id, channel) -> int:
        return self._write(
            """
            UPDATE notification_queue
            SET status='queued', detail='', config_revision=?, updated_at=?
            WHERE decision_id=? AND channel=? AND status='cancelled' AND attempts=0
            """,
            (config_revision, updated_at, decision_id, channel),
        )

    def decision_guard(self, decision_id) -> Record | None:
        return self._one(
            """
            SELECT d.job_id, d.mandate_id, d.mandate_revision, d.decision, d.reason_code, j.action,
            j.trigger_event_id, r.scope_json,
            json_extract(j.checkpoint_json, '$.initial_quote_event') AS initial_quote_event
            FROM contact_decisions d
            JOIN research_jobs j ON j.job_id=d.job_id AND j.mandate_id=d.mandate_id AND
            j.mandate_revision=d.mandate_revision
            JOIN mandate_revisions r ON r.mandate_id=d.mandate_id AND r.revision=d.mandate_revision
            WHERE d.decision_id=?
            """,
            (decision_id,),
        )

    def decision(self, decision_id) -> Record | None:
        return self._one("SELECT * FROM contact_decisions WHERE decision_id=?", (decision_id,))

    def execution_decision(self, execution_id) -> Record | None:
        return self._one(
            """
            SELECT d.decision_id
            FROM execution_jobs x
            JOIN contact_decisions d USING(job_id)
            WHERE x.execution_id=? AND d.mandate_id=x.mandate_id AND d.mandate_revision=x.revision
            """,
            (execution_id,),
        )

    def repeat_count(self, mandate_id, condition_key, created_at, decision_id) -> Record | None:
        return self._one(
            """
            SELECT COUNT(*)
            FROM contact_decisions
            WHERE mandate_id = ? AND condition_key = ? AND created_at >= ? AND decision_id <> ? AND decision IN
            ('send', 'aggregate')
            """,
            (mandate_id, condition_key, created_at, decision_id),
        )

    def channel(self, principal, channel) -> Record | None:
        return self._one(
            "SELECT config FROM notification_channels WHERE principal=? AND channel=?",
            (principal, channel),
        )

    def channel_revision(self, principal, channel) -> Record | None:
        return self._one(
            "SELECT revision FROM notification_channels WHERE principal=? AND channel=?",
            (principal, channel),
        )

    def config(self, principal) -> Record | None:
        return self._one("SELECT * FROM notification_config WHERE principal=?", (principal,))

    def save_channel(self, principal, channel, config) -> int:
        return self._write(
            """
            INSERT INTO notification_channels (principal, channel, config, revision)
            VALUES (?, ?, ?, 1)
            ON CONFLICT(principal, channel) DO UPDATE
            SET config=excluded.config, revision=notification_channels.revision+CASE WHEN
            notification_channels.config!=excluded.config THEN 1 ELSE 0 END
            """,
            (principal, channel, config),
        )

    def save_config(self, principal, revision, enabled, updated_at) -> int:
        return self._write(
            """
            INSERT INTO notification_config (principal, revision, enabled, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(principal) DO UPDATE
            SET revision=excluded.revision, enabled=excluded.enabled, updated_at=excluded.updated_at
            """,
            (principal, revision, enabled, updated_at),
        )

    def audit(self, principal, revision, body, created_at) -> int:
        return self._write(
            """
            INSERT INTO notification_config_audit(principal, revision, body, created_at)
            VALUES(?, ?, ?, ?)
            """,
            (principal, revision, body, created_at),
        )

    def save_prompt(self, decision_id, principal) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO notification_app_prompts (decision_id, principal)
            VALUES (?, ?)
            """,
            (decision_id, principal),
        )

    def enqueue(
        self, *, decision_id, principal, source_id, mandate_id, revision, generation, channel, eligible_at,
        expires_at, updated_at, created_at, config_revision, priority, priority_version, priority_detail,
        adaptive_threshold, adaptive_version, adaptive_detail, research_decision_id,
    ) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO notification_queue(decision_id, principal, source_kind, source_id,
            mandate_id, revision, generation, channel, status, eligible_at, expires_at, updated_at, created_at,
            config_revision, priority, priority_version, priority_detail, adaptive_threshold, adaptive_version,
            adaptive_detail, research_decision_id)
            VALUES(?, ?,'mandate', ?, ?, ?, ?, ?,'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                decision_id, principal, source_id, mandate_id, revision, generation, channel,
                eligible_at, expires_at, updated_at, created_at, config_revision, priority,
                priority_version, priority_detail, adaptive_threshold, adaptive_version,
                adaptive_detail, research_decision_id,
            ),
        )

    def enqueue_strategy(
        self, *, decision_id, principal, source_id, revision, channel, eligible_at, expires_at, updated_at,
        config_revision, priority_detail, created_at, adaptive_detail, title, body,
    ) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO notification_queue(decision_id, principal, source_kind, source_id,
            mandate_id, revision, generation, channel, status, eligible_at, expires_at, updated_at,
            config_revision, priority, priority_version, priority_detail, created_at, adaptive_version,
            adaptive_detail, title, body)
            VALUES(?, ?,'strategy_signal', ?,'', ?, 0, ?,'queued', ?, ?, ?, ?, 95,'unified-v1', ?,
            ?,'v1:bypass', ?, ?, ?)
            """,
            (
                decision_id, principal, source_id, revision, channel, eligible_at, expires_at,
                updated_at, config_revision, priority_detail, created_at, adaptive_detail,
                title, body,
            ),
        )

    def enqueue_evolution(
        self, *, decision_id, principal, source_kind, source_id, channel, eligible_at, expires_at, updated_at,
        config_revision, priority_detail, created_at, adaptive_detail, title, body,
    ) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO notification_queue(decision_id, principal, source_kind, source_id,
            mandate_id, revision, generation, channel, status, eligible_at, expires_at, updated_at,
            config_revision, priority, priority_version, priority_detail, created_at, adaptive_version,
            adaptive_detail, title, body)
            VALUES(?, ?, ?, ?,'', 0, 0, ?,'queued', ?, ?, ?, ?, 85,'unified-v1', ?, ?,'v1:bypass', ?, ?, ?)
            """,
            (
                decision_id, principal, source_kind, source_id, channel, eligible_at,
                expires_at, updated_at, config_revision, priority_detail, created_at,
                adaptive_detail, title, body,
            ),
        )

    def reason(self, decision_id) -> Record | None:
        return self._one(
            """
            SELECT reason_code, condition_result, detail AS decision_detail
            FROM contact_decisions
            WHERE decision_id=?
            """,
            (decision_id,),
        )

    def research_delivered(self, principal, research_decision_id) -> Record | None:
        return self._one(
            "SELECT 1 FROM notification_queue WHERE principal=? AND research_decision_id=?",
            (principal, research_decision_id),
        )

    def delivered(self, principal, decision_id) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM notification_queue
            WHERE principal=? AND decision_id=? AND channel='app' AND status='delivered'
            """,
            (principal, decision_id),
        )

    def acknowledge(self, principal, notification_id, seen_at) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO notification_app_responses (principal, notification_id, seen_at)
            VALUES (?, ?, ?)
            """,
            (principal, notification_id, seen_at),
        )

    def app_deliveries(self, principal) -> list[Record]:
        return self._all(
            """
            SELECT *
            FROM notification_queue
            WHERE principal=? AND channel='app' AND status='delivered' AND research_decision_id IS NOT NULL
            ORDER BY updated_at
            """,
            (principal,),
        )

    def responded(self, principal, notification_id) -> Record | None:
        return self._one(
            "SELECT 1 FROM notification_app_responses WHERE principal=? AND notification_id=?",
            (principal, notification_id),
        )

    def prompt(self, decision_id, principal) -> Record | None:
        return self._one(
            "SELECT 1 FROM notification_app_prompts WHERE decision_id=? AND principal=?",
            (decision_id, principal),
        )

    def attention_delivered(self, attention_id, decision_id) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM notification_queue
            WHERE attention_id=? AND channel='app' AND status='delivered' AND decision_id=?
            """,
            (attention_id, decision_id),
        )

    def app_queue(self, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT q.*, s.strategy_id
            FROM notification_queue q
            LEFT JOIN strategy_signals s ON q.source_kind='strategy_signal' AND s.id=q.source_id
            WHERE q.principal=? AND q.channel='app' AND q.status='delivered' AND q.source_kind IN
            ('strategy_signal','evolution_preview','evolution_applied')
            ORDER BY q.priority DESC, q.updated_at DESC, q.source_id
            LIMIT 100
            """,
            (principal,),
        )

    def test_deliveries(self, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT *
            FROM notification_tests
            WHERE principal=? AND channel='app' AND status='delivered'
            ORDER BY created_at DESC
            LIMIT 20
            """,
            (principal,),
        )

    def find(self, decision_id, channel) -> Record | None:
        return self._one(
            "SELECT * FROM notification_queue WHERE decision_id=? AND channel=?",
            (decision_id, channel),
        )

    def defer_attention(self, eligible_at, decision_id, channel) -> int:
        return self._write(
            """
            UPDATE notification_queue
            SET status='deferred', eligible_at=?
            WHERE decision_id=? AND channel=?
            """,
            (eligible_at, decision_id, channel),
        )

    def cancel(self, detail, updated_at, decision_id, channel) -> int:
        return self._write(
            """
            UPDATE notification_queue
            SET status='cancelled', detail=?, updated_at=?
            WHERE decision_id=? AND channel=?
            """,
            (detail, updated_at, decision_id, channel),
        )

    def defer(self, eligible_at, updated_at, decision_id, channel) -> int:
        return self._write(
            """
            UPDATE notification_queue
            SET status='deferred', eligible_at=?, detail='处于静默时段', updated_at=?
            WHERE decision_id=? AND channel=?
            """,
            (eligible_at, updated_at, decision_id, channel),
        )

    def reserve(self, permit_id, updated_at, decision_id, channel) -> int:
        return self._write(
            """
            UPDATE notification_queue
            SET status='in_flight', permit_id=?, attempts=attempts+1, updated_at=?
            WHERE decision_id=? AND channel=?
            """,
            (permit_id, updated_at, decision_id, channel),
        )

    def touch(self, updated_at, decision_id, channel, permit_id) -> int:
        return self._write(
            """
            UPDATE notification_queue
            SET updated_at=?
            WHERE decision_id=? AND channel=? AND permit_id=?
            """,
            (updated_at, decision_id, channel, permit_id),
        )

    def origin(self) -> Record | None:
        return self._one("SELECT value FROM meta WHERE key='notification_public_origin'")

    def by_permit(self, decision_id, permit_id, channel) -> Record | None:
        return self._one(
            "SELECT * FROM notification_queue WHERE decision_id=? AND permit_id=? AND channel=?",
            (decision_id, permit_id, channel),
        )

    def settle(self, status, detail, eligible_at, updated_at, decision_id, channel) -> int:
        return self._write(
            """
            UPDATE notification_queue
            SET status=?, detail=?, eligible_at=?, updated_at=?
            WHERE decision_id=? AND channel=?
            """,
            (status, detail, eligible_at, updated_at, decision_id, channel),
        )

    def save_receipt(self, decision_id, permit_id, status, detail, created_at, channel) -> int:
        return self._write(
            """
            INSERT INTO notification_receipts(decision_id, permit_id, status, detail, created_at, channel)
            VALUES(?, ?, ?, ?, ?, ?)
            """,
            (decision_id, permit_id, status, detail, created_at, channel),
        )

    def channels_to_sync(self, expires_at) -> list[Record]:
        return self._all(
            """
            SELECT DISTINCT q.decision_id, q.generation, d.job_id
            FROM notification_queue q
            JOIN contact_decisions d ON d.decision_id=q.research_decision_id
            WHERE q.status IN ('queued','deferred','retry') AND q.expires_at>?
            """,
            (expires_at,),
        )

    def mark_unknown(self, now, cutoff) -> int:
        return self._write(
            """
            UPDATE notification_queue
            SET status='unknown', detail='发送后未取得确定回执，禁止自动重发', updated_at=?
            WHERE status='in_flight' AND updated_at<?
            """,
            (now, cutoff),
        )

    def eligible(self, eligible_at) -> Iterator[Record]:
        return self._rows(
            """
            SELECT decision_id, channel
            FROM notification_queue
            WHERE status IN ('queued','deferred','retry') AND eligible_at<=?
            ORDER BY priority DESC, eligible_at ASC, decision_id, channel
            """,
            (eligible_at,),
        )

    def set_origin(self, value) -> int:
        return self._write(
            """
            INSERT INTO meta(key, value)
            VALUES('notification_public_origin', ?)
            ON CONFLICT(key) DO UPDATE
            SET value=excluded.value
            """,
            (value,),
        )

    def cancel_strategy_notifications(self, updated_at, principal, strategy_id) -> int:
        return self._write(
            """
            UPDATE notification_queue
            SET status='cancelled', detail='策略已删除', updated_at=?
            WHERE principal=? AND source_kind IN ('evolution_preview','evolution_applied') AND
            json_extract(priority_detail,'$.strategy_id')=? AND status IN
            ('queued','deferred','retry','in_flight')
            """,
            (updated_at, principal, strategy_id),
        )

    def signal_statuses(self, source_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT channel, status, detail, attempts, updated_at
            FROM notification_queue
            WHERE source_kind='strategy_signal' AND source_id=?
            ORDER BY channel
            """,
            (source_id,),
        )

    def cancel_archived(self, principal, strategy_id) -> int:
        return self._write(
            """
            UPDATE notification_queue
            SET status='cancelled', detail='模拟记录已封存'
            WHERE principal=? AND source_kind='strategy_signal' AND status IN ('queued','deferred','retry') AND
            source_id IN (SELECT id
            FROM strategy_signals
            WHERE principal=? AND strategy_id=?)
            """,
            (principal, principal, strategy_id),
        )

    def cancel_watch(self, detail, updated_at, mandate_id) -> int:
        return self._write(
            """
            UPDATE notification_queue
            SET status='cancelled', detail=?, updated_at=?
            WHERE mandate_id=? AND status IN ('queued','deferred','retry')
            """,
            (detail, updated_at, mandate_id),
        )

    def visible(self, principal: str, decision_ids: Sequence[str] | None) -> list[Record]:
        sql = """SELECT * FROM notification_queue WHERE principal=? AND source_kind IN
                 ('mandate','strategy_signal','evolution_preview','evolution_applied')"""
        params = [principal]
        if decision_ids is not None:
            sql += " AND source_kind='mandate' AND decision_id IN (SELECT value FROM json_each(?))"
            params.append(json.dumps(list(decision_ids)))
        return self._all(sql + " ORDER BY priority DESC, eligible_at ASC, updated_at DESC LIMIT 200", params)

    def cancel_signals(self, principal: str, signal_ids: Sequence[str], now: float) -> int:
        return self._write(
            """UPDATE notification_queue SET status='cancelled', detail='策略已删除', updated_at=?
               WHERE principal=? AND source_kind='strategy_signal'
               AND source_id IN (SELECT value FROM json_each(?))
               AND status IN ('queued','deferred','retry','in_flight')""",
            (now, principal, json.dumps(list(signal_ids))),
        )
