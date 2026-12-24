-- Independent snapshot of each complete dependency list. No provider payloads.
CREATE TABLE IF NOT EXISTS data_source_use_sets (
    principal TEXT NOT NULL,
    kind TEXT NOT NULL,
    object_id TEXT NOT NULL,
    session TEXT NOT NULL,
    version INTEGER NOT NULL,
    member_count INTEGER NOT NULL,
    membership_digest TEXT NOT NULL,
    PRIMARY KEY(principal,kind,object_id)
);
CREATE INDEX IF NOT EXISTS data_source_set_session ON data_source_use_sets(principal,session,kind);
-- Observation times are local facts. A supplier cannot backdate them.
CREATE TABLE IF NOT EXISTS data_source_first_seen (
    principal TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    version_key TEXT NOT NULL,
    first_observed_at TEXT NOT NULL,
    PRIMARY KEY(principal,connection_id,version_key)
);
-- Counts and bounded failure codes only. These are never accepted inputs.
CREATE TABLE IF NOT EXISTS data_source_attempt_quality (
    attempt_id INTEGER PRIMARY KEY REFERENCES data_source_attempts(id) ON DELETE CASCADE,
    expected INTEGER NOT NULL,
    accepted INTEGER NOT NULL,
    rejected INTEGER NOT NULL,
    reason TEXT NOT NULL
);
