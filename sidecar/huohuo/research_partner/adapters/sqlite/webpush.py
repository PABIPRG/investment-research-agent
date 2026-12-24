"""浏览器推送的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator

from ...repositories.records import Record
from .base import SQLiteQueries


class Webpush(SQLiteQueries):
    def initialized(self) -> Record | None:
        return self._one("SELECT 1 FROM notification_webpush_keys WHERE id=1")

    def deliveries(self, decision_id, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT d.id, d.label, r.status, r.detail
            FROM notification_webpush_deliveries r
            JOIN notification_webpush_devices d ON d.id=r.subscription_id
            WHERE r.decision_id=? AND d.principal=?
            ORDER BY d.created_at, d.id
            """,
            (decision_id, principal),
        )

    def public_key(self) -> Record | None:
        return self._one("SELECT public_key FROM notification_webpush_keys WHERE id=1")

    def initialize(self, private_key, public_key) -> int:
        return self._write(
            "INSERT INTO notification_webpush_keys (id, private_key, public_key) VALUES (1,?,?)",
            (private_key, public_key),
        )

    def active_count(self, principal) -> Record | None:
        return self._one(
            """
            SELECT count(*)
            FROM notification_webpush_devices
            WHERE principal=? AND status='active'
            """,
            (principal,),
        )

    def devices(self, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT *
            FROM notification_webpush_devices
            WHERE principal=?
            ORDER BY created_at, id
            """,
            (principal,),
        )

    def by_endpoint(self, endpoint_hash) -> Record | None:
        return self._one(
            "SELECT * FROM notification_webpush_devices WHERE endpoint_hash=?",
            (endpoint_hash,),
        )

    def renew(self, subscription, label, changed, updated_at, activated_at, device_id) -> int:
        return self._write(
            """
            UPDATE notification_webpush_devices
            SET subscription=?, label=?, status='active', revision=revision+?, updated_at=?, activated_at=?
            WHERE id=?
            """,
            (subscription, label, changed, updated_at, activated_at, device_id),
        )

    def register(
        self, *, identifier, principal, endpoint_hash, subscription, origin, label, created_at, updated_at,
        activated_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO notification_webpush_devices (id, principal, endpoint_hash, subscription, origin,
            label, status, revision, created_at, updated_at, activated_at)
            VALUES (?, ?, ?, ?, ?, ?,'active', 1, ?, ?, ?)
            """,
            (
                identifier, principal, endpoint_hash, subscription, origin, label, created_at,
                updated_at, activated_at,
            ),
        )

    def find(self, identifier) -> Record | None:
        return self._one("SELECT * FROM notification_webpush_devices WHERE id=?", (identifier,))

    def owned(self, identifier, principal) -> Record | None:
        return self._one(
            "SELECT * FROM notification_webpush_devices WHERE id=? AND principal=?",
            (identifier, principal),
        )

    def deactivate(self, status, updated_at, identifier, revision) -> int:
        return self._write(
            """
            UPDATE notification_webpush_devices
            SET status=?, subscription='{}', revision=revision+1, updated_at=?
            WHERE id=? AND revision=? AND status='active'
            """,
            (status, updated_at, identifier, revision),
        )

    def cancel_deliveries(self, updated_at, subscription_id, revision) -> int:
        return self._write(
            """
            UPDATE notification_webpush_deliveries
            SET status='cancelled', detail='设备订阅已停用', updated_at=?
            WHERE subscription_id=? AND revision<=? AND status IN ('queued','retry')
            """,
            (updated_at, subscription_id, revision),
        )

    def statuses(self, decision_id) -> Iterator[Record]:
        return self._rows(
            "SELECT status FROM notification_webpush_deliveries WHERE decision_id=?",
            (decision_id,),
        )

    def private_key(self) -> Record | None:
        return self._one("SELECT private_key FROM notification_webpush_keys WHERE id=1")

    def queue(self, decision_id, updated_at, principal, activated_before) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO notification_webpush_deliveries(decision_id, subscription_id, revision,
            status, updated_at) SELECT ?, id, revision,'queued', ?
            FROM notification_webpush_devices
            WHERE principal=? AND status='active' AND activated_at<=?
            """,
            (decision_id, updated_at, principal, activated_before),
        )

    def pending(self, decision_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT *
            FROM notification_webpush_deliveries
            WHERE decision_id=? AND status IN ('queued','retry')
            ORDER BY rowid
            """,
            (decision_id,),
        )

    def cancel(self, updated_at, decision_id, subscription_id) -> int:
        return self._write(
            """
            UPDATE notification_webpush_deliveries
            SET status='cancelled', detail='设备订阅已变化', updated_at=?
            WHERE decision_id=? AND subscription_id=? AND status IN ('queued','retry')
            """,
            (updated_at, decision_id, subscription_id),
        )

    def reserve(self, permit_id, updated_at, decision_id, subscription_id) -> int:
        return self._write(
            """
            UPDATE notification_webpush_deliveries
            SET status='in_flight', attempts=attempts+1, permit_id=?, updated_at=?
            WHERE decision_id=? AND subscription_id=? AND status IN ('queued','retry')
            """,
            (permit_id, updated_at, decision_id, subscription_id),
        )

    def settle(self, status, detail, updated_at, decision_id, subscription_id, permit_id) -> int:
        return self._write(
            """
            UPDATE notification_webpush_deliveries
            SET status=?, detail=?, updated_at=?
            WHERE decision_id=? AND subscription_id=? AND permit_id=? AND status='in_flight'
            """,
            (status, detail, updated_at, decision_id, subscription_id, permit_id),
        )

    def save_target(self, test_id, subscription_id, revision) -> int:
        return self._write(
            """
            INSERT INTO notification_webpush_test_targets (test_id, subscription_id, revision)
            VALUES (?, ?, ?)
            """,
            (test_id, subscription_id, revision),
        )

    def target(self, test_id) -> Record | None:
        return self._one("SELECT * FROM notification_webpush_test_targets WHERE test_id=?", (test_id,))

    def recover(self, now, cutoff) -> int:
        return self._write(
            """
            UPDATE notification_webpush_deliveries
            SET status='unknown', detail='发送中断，禁止自动重发', updated_at=?
            WHERE status='in_flight' AND updated_at<?
            """,
            (now, cutoff),
        )
