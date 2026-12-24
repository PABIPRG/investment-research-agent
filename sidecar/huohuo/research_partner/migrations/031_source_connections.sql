-- Keep 028 preferences, secrets, and health keyed by (owner, connection).
-- A pre-existing provider id designates exactly one personal connection.
CREATE TABLE IF NOT EXISTS data_source_connections (
    principal TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    profile TEXT NOT NULL,
    adapter_id TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 1,
    credential_revision INTEGER NOT NULL DEFAULT 0,
    scope_revision INTEGER NOT NULL DEFAULT 0,
    scope_json TEXT NOT NULL DEFAULT '{}',
    removed INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(principal, connection_id)
);
CREATE INDEX IF NOT EXISTS data_source_connections_owner ON data_source_connections(principal, profile, adapter_id);
INSERT OR IGNORE INTO data_source_connections(principal, connection_id, profile, adapter_id, revision, credential_revision, updated_at)
SELECT owner.principal, owner.provider_id, 'personal', owner.provider_id,
       max(1, coalesce(p.revision,0) + coalesce(c.revision,0)), coalesce(c.revision,0), coalesce(c.updated_at,p.updated_at)
FROM (SELECT principal, provider_id FROM data_source_providers UNION SELECT principal, provider_id FROM data_source_configs) owner
LEFT JOIN data_source_providers p USING(principal, provider_id)
LEFT JOIN data_source_configs c USING(principal, provider_id);
CREATE TABLE IF NOT EXISTS data_source_operations (
    principal TEXT NOT NULL,
    request_id TEXT NOT NULL,
    payload_digest TEXT NOT NULL,
    receipt TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(principal, request_id)
);
CREATE TABLE IF NOT EXISTS data_source_upstreams (
    principal TEXT NOT NULL,
    profile TEXT NOT NULL,
    upstream TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(principal, profile, upstream)
);
CREATE TABLE IF NOT EXISTS data_source_routes (
    principal TEXT NOT NULL,
    profile TEXT NOT NULL,
    market TEXT NOT NULL,
    capability TEXT NOT NULL,
    mode TEXT NOT NULL,
    connections_json TEXT NOT NULL,
    revision INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(principal, profile, market, capability)
);
CREATE TABLE IF NOT EXISTS data_source_verifications (
    principal TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    market TEXT NOT NULL,
    capability TEXT NOT NULL,
    upstream TEXT NOT NULL,
    revision INTEGER NOT NULL,
    upstream_revision INTEGER NOT NULL,
    status TEXT NOT NULL,
    details TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    PRIMARY KEY(principal, connection_id, market, capability, upstream)
);
-- Attempts carry routing facts and reason codes only, never supplier payloads.
CREATE TABLE IF NOT EXISTS data_source_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    principal TEXT NOT NULL,
    profile TEXT NOT NULL,
    execution_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    market TEXT NOT NULL,
    capability TEXT NOT NULL,
    upstream TEXT NOT NULL,
    status TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS data_source_attempt_lookup ON data_source_attempts(principal,profile,connection_id,id);
