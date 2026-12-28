"""只对授权分页选出的委托聚合。历史只读计数、状态和需要展示的最近一条。"""
from __future__ import annotations

import json
from typing import TYPE_CHECKING

from ...models import Mandate
from ...summary import MandateSummary
from .base import SQLiteQueries
from .history import EVIDENCE, EXECUTIONS

if TYPE_CHECKING:
    from ..sqlite_store import SqliteBusinessStore


_IDS = "(SELECT value FROM json_each(?))"


class SummaryQueries(SQLiteQueries):
    def page(self, store: SqliteBusinessStore, principal: str, mandates: list[Mandate]) -> list[MandateSummary]:
        if not mandates:
            return []
        page = {m.mandate_id: MandateSummary(m) for m in mandates}
        ids = json.dumps(list(page))

        # 与单条查询共用模型解析。需求含旧版本，依赖和日程只取当前版本的有效项。
        for row in self._rows(f"""
            SELECT r.*, g.generation FROM mandate_revisions r
            JOIN mandates m ON m.mandate_id=r.mandate_id AND m.current_revision=r.revision
            LEFT JOIN mandate_generation g ON g.mandate_id=r.mandate_id
            WHERE r.mandate_id IN {_IDS}""", (ids,)):
            item = page[row["mandate_id"]]
            item.revision = store._revision_from_row(row)
            item.generation = row["generation"]
        for row in self._rows(f"""
            SELECT s.* FROM mandate_subjects s JOIN mandates m USING(mandate_id)
            WHERE s.mandate_id IN {_IDS} AND s.revision=m.current_revision
            ORDER BY s.mandate_id, s.role, s.entity_id""", (ids,)):
            page[row["mandate_id"]].subjects.append(store._subject_from_row(row))
        for row in self._rows(f"""
            SELECT * FROM mandate_requirements WHERE mandate_id IN {_IDS}
            ORDER BY mandate_id, created_at, requirement_id""", (ids,)):
            page[row["mandate_id"]].requirements.append(store._requirement_from_row(row))
        for row in self._rows(f"""
            SELECT d.* FROM tracking_dependencies d JOIN mandates m USING(mandate_id)
            WHERE d.mandate_id IN {_IDS} AND d.revision=m.current_revision AND d.active=1
            ORDER BY d.mandate_id, d.dependency_id""", (ids,)):
            page[row["mandate_id"]].dependencies.append(store._dependency_from_row(row))
        for row in self._rows(f"""
            SELECT s.* FROM mandate_schedules s JOIN mandates m USING(mandate_id)
            WHERE s.mandate_id IN {_IDS} AND s.revision=m.current_revision AND s.enabled=1
            ORDER BY s.mandate_id, s.next_due_at, s.schedule_id""", (ids,)):
            page[row["mandate_id"]].schedules.append(store._schedule_from_row(row))
        for row in self._rows(f"""
            SELECT * FROM investment_collections WHERE principal=? AND mandate_id IN {_IDS}""", (principal, ids)):
            page[row["mandate_id"]].collection = row
        if any(item.revision and item.revision.basis.get("position_risk") for item in page.values()):
            for row in self._rows(f"""
                SELECT b.*, EXISTS(
                    SELECT 1 FROM contact_decisions d WHERE d.mandate_id=b.mandate_id AND d.decision='send'
                ) AS consumed FROM position_risk_bindings b
                WHERE b.principal=? AND b.mandate_id IN {_IDS}""", (principal, ids)):
                page[row["mandate_id"]].position = row
        for row in self._rows(f"""
            SELECT p.baseline_json, j.mandate_revision, p.mandate_id FROM mandate_progress p
            LEFT JOIN research_job_results r ON r.result_id=p.last_result_id
            LEFT JOIN research_jobs j ON j.job_id=r.job_id
            WHERE p.mandate_id IN {_IDS}""", (ids,)):
            page[row["mandate_id"]].baseline = row
        for row in self._rows("""
            SELECT i.value AS mandate_id, a.version, a.bindings, a.business_key, a.epoch
            FROM json_each(?) i JOIN data_source_agreements a
              ON a.principal=? AND a.target='mandate/' || i.value
             AND a.version=(SELECT max(v.version) FROM data_source_agreements v
                            WHERE v.principal=a.principal AND v.target=a.target)""", (ids, principal)):
            page[row["mandate_id"]].agreement = row

        self._history(store, page, ids)
        return list(page.values())

    def _history(self, store: SqliteBusinessStore, page: dict[str, MandateSummary], ids: str) -> None:
        for row in self._rows(f"""
            SELECT x.mandate_id, count(*) AS total,
                   CASE WHEN x.revision=m.current_revision THEN e.status END AS state
            FROM execution_jobs x JOIN mandates m USING(mandate_id)
            LEFT JOIN executions e ON e.id=x.execution_id
            WHERE x.mandate_id IN {_IDS} GROUP BY x.mandate_id, state""", (ids,)):
            item = page[row["mandate_id"]]
            item.counts["research"] += row["total"]
            if row["state"] is not None:
                item.states.add(row["state"])
        for row in self._rows(f"""
            SELECT x.mandate_id, count(*) AS total FROM {EVIDENCE}
            WHERE x.mandate_id IN {_IDS} GROUP BY x.mandate_id""", (ids,)):
            page[row["mandate_id"]].counts["evidence"] = row["total"]
        for row in self._rows(f"""
            WITH ranked AS (
                SELECT mandate_id, decision_id, count(*) OVER (PARTITION BY mandate_id) AS total,
                       row_number() OVER (PARTITION BY mandate_id ORDER BY created_at DESC, decision_id DESC) AS n
                FROM contact_decisions WHERE mandate_id IN {_IDS}
            )
            SELECT d.*, r.total FROM ranked r JOIN contact_decisions d USING(decision_id) WHERE r.n=1""", (ids,)):
            item = page[row["mandate_id"]]
            item.counts["notifications"] = row["total"]
            item.decision = store.repositories.history.decision(row)

        # 最近进展优先当前版本，允许回看历史。失败处理严格限定当前版本、当前代次。
        jobs = {}
        for row in self._rows(f"""
            WITH ranked AS (
                SELECT x.mandate_id, x.execution_id, x.revision, x.job_id,
                       row_number() OVER (PARTITION BY x.mandate_id
                           ORDER BY (x.revision=m.current_revision) DESC, e.created_at DESC, e.id DESC) AS n
                FROM {EXECUTIONS} JOIN mandates m ON m.mandate_id=x.mandate_id
                WHERE x.mandate_id IN {_IDS}
            )
            SELECT x.mandate_id, e.id AS execution_id, e.status, e.created_at, e.updated_at,
                   substr(json_extract(e.result,'$.error'),1,240) AS error,
                   x.revision AS mandate_revision, x.job_id
            FROM ranked x JOIN executions e ON e.id=x.execution_id WHERE x.n=1""", (ids,)):
            item = page[row["mandate_id"]]
            item.latest = dict(row)
            del item.latest["mandate_id"]
            jobs[row["job_id"]] = item
        for row in self._rows(f"""
            WITH ranked AS (
                SELECT x.mandate_id, x.execution_id, x.job_id, x.revision, x.generation, j.action,
                       row_number() OVER (PARTITION BY x.mandate_id ORDER BY e.created_at DESC, e.rowid DESC) AS n
                FROM {EXECUTIONS} JOIN research_jobs j ON j.job_id=x.job_id
                JOIN mandates m ON m.mandate_id=x.mandate_id AND x.revision=m.current_revision
                JOIN mandate_generation g ON g.mandate_id=x.mandate_id AND x.generation=g.generation
                WHERE x.mandate_id IN {_IDS} AND m.status='tracking'
            )
            SELECT x.mandate_id, e.id, e.status, e.updated_at, json_extract(e.result,'$.failure_code') AS failure_code,
                   x.job_id, x.revision AS mandate_revision, x.generation, x.action
            FROM ranked x JOIN executions e ON e.id=x.execution_id WHERE x.n=1""", (ids,)):
            page[row["mandate_id"]].failure = row
        if jobs:
            job_ids = json.dumps(list(jobs))
            for row in self._rows(f"""
                SELECT job_id, stale FROM research_job_results WHERE job_id IN {_IDS}""", (job_ids,)):
                jobs[row["job_id"]].stale = bool(row["stale"])
            for row in self._rows(f"""
                SELECT * FROM contact_decisions WHERE job_id IN {_IDS}
                ORDER BY job_id, created_at, decision_id""", (job_ids,)):
                jobs[row["job_id"]].job_decisions.append(store.repositories.history.decision(row))
