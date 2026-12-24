"""委托历史的 SQLite 读写。"""
from __future__ import annotations

import json
from collections.abc import Iterator, Sequence

from ...models import ContactDecision
from ...repositories.records import Record
from .base import SQLiteQueries
from .codec import _loads, _parse


EXECUTIONS = " executions e JOIN execution_jobs x ON x.execution_id=e.id "
EVIDENCE = """ evidence v JOIN attempts a ON a.id=v.attempt_id
               JOIN execution_jobs x ON x.execution_id=a.execution_id """
RESULTS = "research_job_results r JOIN execution_jobs x USING(job_id)"


class History(SQLiteQueries):
    def stale(self, job_id) -> Record | None:
        return self._one("SELECT stale FROM research_job_results WHERE job_id=?", (job_id,))

    def execution_count(self, mandate_id) -> Record | None:
        return self._one("SELECT count(*) FROM execution_jobs WHERE mandate_id=?", (mandate_id,))

    def decision_count(self, mandate_id) -> Record | None:
        return self._one("SELECT count(*) FROM contact_decisions WHERE mandate_id=?", (mandate_id,))

    def execution_time(self, execution_id) -> Record | None:
        return self._one("SELECT id AS execution_id,created_at FROM executions WHERE id=?", (execution_id,))

    def executions(self, mandate_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT e.*, x.revision AS mandate_revision
            FROM executions e
            JOIN execution_jobs x ON e.id=x.execution_id
            WHERE x.mandate_id=?
            ORDER BY e.created_at DESC
            """,
            (mandate_id,),
        )

    def results(self, mandate_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT r.*
            FROM research_job_results r
            JOIN research_jobs j ON j.job_id=r.job_id
            WHERE j.mandate_id=?
            ORDER BY r.received_at DESC
            """,
            (mandate_id,),
        )

    def decision(self, row: Record) -> ContactDecision:
        return ContactDecision(
            decision_id=row["decision_id"],
            mandate_id=row["mandate_id"],
            mandate_revision=row["mandate_revision"],
            job_id=row["job_id"],
            decision=row["decision"],
            reason_code=row["reason_code"],
            condition_result=row["condition_result"],
            detail=row["detail"],
            evidence_ref=row["evidence_ref"],
            dedupe_key=row["dedupe_key"],
            condition_key=row["condition_key"] or "",
            eligible_at=_parse(row["eligible_at"]),
            expires_at=_parse(row["expires_at"]),
            created_at=_parse(row["created_at"]),
            adaptive_action=row["adaptive_action"] or "",
            adaptive_score=row["adaptive_score"],
            adaptive_threshold=row["adaptive_threshold"],
            adaptive_version=row["adaptive_version"] or "",
            adaptive_detail=_loads(row["adaptive_detail"], {}),
        )

    def latest(self, mandate_id: str, revision: int) -> Record | None:
        return self._one(
            f"""SELECT e.id AS execution_id, e.status, e.created_at, e.updated_at,
                       substr(json_extract(e.result,'$.error'),1,240) AS error,
                       x.revision AS mandate_revision, x.job_id
                FROM {EXECUTIONS} WHERE x.mandate_id=?
                ORDER BY (x.revision=?) DESC, e.created_at DESC, e.id DESC LIMIT 1""",
            (mandate_id, revision),
        )

    def evidence_count(self, mandate_id: str) -> int:
        return self._one(f"SELECT count(*) FROM {EVIDENCE} WHERE x.mandate_id=?", (mandate_id,))[0]

    def states(self, mandate_id: str, revision: int) -> list[str]:
        rows = self._rows(
            f"SELECT DISTINCT e.status FROM {EXECUTIONS} WHERE x.mandate_id=? AND x.revision=?",
            (mandate_id, revision),
        )
        return [r[0] for r in rows]

    def job_results(self, mandate_id: str, job_id: str) -> list[Record]:
        return self._all(
            f"""SELECT r.job_id, r.stale, r.evidence_batch_id, r.structured_result_json, x.execution_id
                FROM {RESULTS} WHERE x.mandate_id=? AND r.job_id=?""",
            (mandate_id, job_id),
        )

    def job_evidence(
        self, mandate_id: str, job_id: str, references: Sequence[str], limit: int,
    ) -> list[Record]:
        return self._all(
            f"""SELECT v.*, a.status AS attempt_status FROM {EVIDENCE}
                WHERE x.mandate_id=? AND x.job_id=? AND v.id IN (SELECT value FROM json_each(?))
                ORDER BY v.created_at, v.id LIMIT ?""",
            (mandate_id, job_id, json.dumps(list(references)), limit),
        )

    def page(
        self, *, principal: str, mid: str, section: str, scope_key: str, managed: bool,
        cursor: str | None, inclusive: bool, limit: int,
    ) -> list[Record] | None:
        """排序使用时间和稳定编号。游标必须属于同一查询，缺失返回 None，空页返回 []。"""
        tables = {
            'research': (EXECUTIONS, 'e', 'id', 'x.mandate_id', mid),
            'activity': (EXECUTIONS, 'e', 'id', 'x.mandate_id', mid),
            'evidence': (EVIDENCE, 'v', 'id', 'x.mandate_id', mid),
            'notifications': ('contact_decisions d', 'd', 'decision_id', 'd.mandate_id', mid),
            'sources': ('source_versions s', 's', 'event_id', 's.scope_key', scope_key),
            'facts': ('investment_run_facts f JOIN execution_jobs x USING(execution_id)', 'f', 'execution_id', 'x.mandate_id', mid),
        }
        table, alias, key, owner, value = tables[section]
        fields = {'research': 'e.*,x.revision AS mandate_revision,x.job_id',
                  'activity': """e.id,e.status,e.created_at,e.updated_at,x.revision AS mandate_revision,
                      json_extract(e.scope,'$.operation') AS operation,
                      (SELECT json_extract(r.basis_json, '$.entity_confirmation.label') FROM mandate_revisions r
                         WHERE r.mandate_id=x.mandate_id AND r.revision=x.revision
                           AND json_extract(r.basis_json,'$.entity_confirmation.entity_id') =
                               json_extract(e.scope,'$.entity_id')) AS subject_label,
                      substr(json_extract(e.result,'$.summary'),1,1601) AS summary,
                      substr(json_extract(e.result,'$.error'),1,241) AS error,
                      json_array_length(e.result,'$.evidence_ids') AS evidence_count,
                      EXISTS(SELECT 1 FROM json_each(e.result,'$.judgements') j
                        WHERE json_extract(j.value,'$.judgement') IN ('unknown','error')) AS uncertain""",
                  'evidence': 'v.*,a.status AS attempt_status',
                  'sources': 's.event_id,s.version,s.source,s.observed_at'}.get(section, alias + '.*')
        query = ' FROM ' + table + ' WHERE ' + owner + '=?'
        params = [value]
        if section == 'activity':
            query += " AND e.status IN ('succeeded','failed','interrupted')"
        if section == 'sources':
            query += ' AND s.principal=?'
            params.append(principal)
            if managed:
                query = (" FROM source_versions s WHERE s.principal=? AND EXISTS "
                         "(SELECT 1 FROM data_source_uses u WHERE u.principal=s.principal "
                         "AND u.kind='source_event' AND u.object_id=s.event_id AND u.session=?)")
                params = [principal,"mandate/"+mid]
        # Use the record's stable timestamp and unique id as a keyset, also for notification deep links.
        stamp = {'sources': 'observed_at', 'facts': None}.get(section, 'created_at')
        ordering = ([alias + '.' + stamp] if stamp else []) + [alias + '.' + key]
        if cursor is not None:
            anchor = self._one('SELECT ' + ','.join(ordering) + query + ' AND ' + alias + '.' + key + '=?',
                                [*params, cursor])
            if anchor is None:
                return None
            operator = '<=' if inclusive else '<'
            query += ' AND (' + ','.join(ordering) + ')' + operator + '(' + ','.join('?' for _ in anchor) + ')'
            params.extend(tuple(anchor))
        return self._all('SELECT ' + fields + query + ' ORDER BY ' + ','.join(x+' DESC' for x in ordering)
                          + ' LIMIT ?', [*params, limit])
