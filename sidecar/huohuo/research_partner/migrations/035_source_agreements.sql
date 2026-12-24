-- An immutable accepted revision belongs to one business object, never to a ticker.
CREATE TABLE data_source_agreements (
    principal TEXT NOT NULL,
    target TEXT NOT NULL,
    version INTEGER NOT NULL,
    business_key TEXT NOT NULL,
    epoch TEXT NOT NULL,
    bindings TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (principal, target, version)
);
-- Previews are stateless. Cancellation does not create pending business commands.
CREATE TABLE data_source_signer (
    id INTEGER PRIMARY KEY CHECK (id=1), secret BLOB NOT NULL
);
INSERT INTO data_source_signer VALUES (1,randomblob(32));
CREATE TABLE data_source_check_leases (
    principal TEXT NOT NULL,
    target TEXT NOT NULL,
    scope_key TEXT NOT NULL,
    lease TEXT NOT NULL,
    expires_at REAL NOT NULL,
    PRIMARY KEY(principal,target)
);
-- The last completed check remains visible while a connection awaits renewal.
CREATE TABLE data_source_rechecks (
    principal TEXT NOT NULL,
    target TEXT NOT NULL,
    PRIMARY KEY(principal,target)
);
CREATE TABLE data_source_job_bindings (
    job_id TEXT PRIMARY KEY,
    principal TEXT NOT NULL,
    target TEXT NOT NULL,
    scope_key TEXT NOT NULL
);
CREATE INDEX data_source_job_target ON data_source_job_bindings(principal,target);
CREATE TABLE data_source_observations (
    principal TEXT NOT NULL,
    scope_key TEXT NOT NULL,
    latest_at REAL NOT NULL,
    proof_json TEXT NOT NULL,
    PRIMARY KEY(principal,scope_key)
);
