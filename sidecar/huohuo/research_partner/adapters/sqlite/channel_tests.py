"""通知测试的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator

from ...repositories.records import Record
from .base import SQLiteQueries


class ChannelTests(SQLiteQueries):
    def recover(self, now, principal, cutoff) -> int:
        return self._write(
            """
            UPDATE notification_tests
            SET status='unknown', detail='发送后未取得确定回执，禁止自动重发', updated_at=?
            WHERE principal=? AND status='in_flight' AND updated_at<=?
            """,
            (now, principal, cutoff),
        )

    def owned(self, test_id, principal, session) -> Record | None:
        return self._one(
            "SELECT * FROM notification_tests WHERE test_id=? AND principal=? AND session=?",
            (test_id, principal, session),
        )

    def history(self, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT *
            FROM notification_tests
            WHERE principal=?
            ORDER BY created_at DESC, test_id DESC
            LIMIT 20
            """,
            (principal,),
        )

    def cancel(self, updated_at, test_id) -> int:
        return self._write(
            """
            UPDATE notification_tests
            SET status='cancelled', detail='已取消测试，未发送消息', updated_at=?
            WHERE test_id=?
            """,
            (updated_at, test_id),
        )

    def prepared(self, principal, session, request_key) -> Record | None:
        return self._one(
            "SELECT * FROM notification_tests WHERE principal=? AND session=? AND request_key=?",
            (principal, session, request_key),
        )

    def create(
        self, *, test_id, principal, session, request_key, fingerprint, channel, config_revision,
        channel_revision, target_summary, status, detail, created_at, updated_at, expires_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO notification_tests (test_id, principal, session, request_key, fingerprint, channel,
            config_revision, channel_revision, target_summary, status, detail, created_at, updated_at,
            expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                test_id, principal, session, request_key, fingerprint, channel,
                config_revision, channel_revision, target_summary, status, detail, created_at,
                updated_at, expires_at,
            ),
        )

    def set_target(self, target_summary, test_id) -> int:
        return self._write(
            "UPDATE notification_tests SET target_summary=? WHERE test_id=?",
            (target_summary, test_id),
        )

    def start(self, updated_at, test_id) -> int:
        return self._write(
            """
            UPDATE notification_tests
            SET status='in_flight', detail='正在发送测试提醒，请勿重复提交', updated_at=?
            WHERE test_id=?
            """,
            (updated_at, test_id),
        )

    def finish(self, status, detail, updated_at, test_id) -> int:
        return self._write(
            """
            UPDATE notification_tests
            SET status=?, detail=?, updated_at=?
            WHERE test_id=? AND status IN ('in_flight','unknown')
            """,
            (status, detail, updated_at, test_id),
        )
