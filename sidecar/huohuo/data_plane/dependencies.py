"""Commit the complete list of dependencies, including non-displayed selection inputs."""
from __future__ import annotations

import json
from itertools import groupby

from ..contracts import Invalid, canonical
from ..execution import digest

_UNVERIFIED = "必要依据缺失或已经变化，无法完整复核"
_ROLES = ("value","filter","calculation","verification","trigger")


def _identity(row):
    return row["principal"],row["kind"],row["object_id"]


def _fingerprint(rows):
    # Sorted stable columns include the proof, its actual reference, the use
    # and the result. Exclude only the storage timestamp for idempotent writes.
    return digest(sorted(tuple(r)[:11] for r in rows))


def _header(db, key, session, rows, version):
    principal, kind, object_id = key
    db.evidence.save_manifest(
        principal=principal,
        kind=kind,
        object_id=object_id,
        session=session,
        version=version,
        member_count=len(rows),
        membership_digest=_fingerprint(rows),
    )


def snapshot_previous(db):
    """Only at the 035 → 036 boundary. Preserve old proofs and their original validator."""
    records = db.evidence.previous_uses()
    for key, group in groupby(records,_identity):
        rows = list(group)
        _header(db,key,rows[0]["session"],rows,1)


def members(db, principal, kind, object_id, session=None, *, allow_new=False):
    key = (principal,kind,object_id)
    head = db.evidence.manifest(*key)
    rows = db.evidence.members(*key)
    if allow_new and not head and not rows:
        return []
    if (not head or not rows or head["version"] not in (1,2)
            or (session is not None and head["session"] != session)
            or head["member_count"]!=len(rows) or head["membership_digest"]!=_fingerprint(rows)):
        raise Invalid(_UNVERIFIED)
    try:
        for r in rows:
            ref = json.loads(r["reference_json"])
            if (r["role"] not in _ROLES or r["session"]!=head["session"]
                    or r["result_digest"]!=rows[0]["result_digest"]
                    or digest(ref)!=r["proof"] or ref["connection_id"]!=r["connection_id"]
                    or not isinstance(json.loads(r["fields_json"]),list)):
                raise Invalid(_UNVERIFIED)
    except (KeyError,TypeError,ValueError):
        raise Invalid(_UNVERIFIED) from None
    return rows


def bind(ledger, principal, session, kind, object_id, inputs, result, profile):
    if not ledger.store.in_write_transaction:
        raise RuntimeError("来源与结果需要在同一写事务内保存")
    db = ledger.store.repositories
    previous = members(db,principal,kind,object_id,session,allow_new=True)
    fingerprint = digest(result)
    rows = {}
    sources = {}
    for source,role,fields,formula in inputs:
        if role not in _ROLES:
            raise Invalid("未知依据类型")
        proof = digest(source)
        sources[proof] = source
        row = (principal,session,kind,object_id,role,source["connection_id"],proof,canonical(source),
               canonical(sorted(set(fields))),formula,fingerprint)
        if rows.setdefault((role,proof),row)!=row:
            raise Invalid("同一版本的依据用途冲突")
    ledger.authorize(principal,sources.values(),("evidence",),profile=profile)
    if previous:
        if _fingerprint(previous)!=_fingerprint(rows.values()):
            raise Invalid("依据与原始结果不一致")
        return
    now = ledger.registry._now_iso()
    db.evidence.save_uses(((*row,now) for row in rows.values()))
    _header(db,(principal,kind,object_id),session,rows.values(),2)


def inherited(ledger, principal, kind, key, session):
    """Carry the original field dependencies through the program's own receipt aliases."""
    return [(json.loads(r["reference_json"]),r["role"],json.loads(r["fields_json"]),r["formula"])
            for r in ledger.rows(principal,kind,key,session)]


def session_ids(db, principal, session, kind):
    # Even if every row for one filter vanished, it cannot silently disappear
    # from a subsequent analysis. Include both indexes to detect missing headers.
    ids = db.evidence.session_objects(principal, session, kind)
    result = []
    for (key,) in ids:
        members(db,principal,kind,key,session)
        result.append(key)
    return result
