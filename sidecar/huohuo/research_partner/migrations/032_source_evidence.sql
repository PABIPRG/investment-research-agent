-- An adoption is a digest of a program-created reference. No reusable quotes.
CREATE TABLE IF NOT EXISTS data_source_adoptions (
    principal TEXT NOT NULL,
    proof TEXT NOT NULL,
    execution_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(principal,proof)
);
CREATE TABLE IF NOT EXISTS data_source_uses (
    principal TEXT NOT NULL,
    session TEXT NOT NULL,
    kind TEXT NOT NULL,
    object_id TEXT NOT NULL,
    role TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    proof TEXT NOT NULL,
    reference_json TEXT NOT NULL,
    fields_json TEXT NOT NULL,
    formula TEXT NOT NULL,
    result_digest TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(principal,kind,object_id,role,proof),
    FOREIGN KEY(principal,proof) REFERENCES data_source_adoptions(principal,proof)
);
CREATE INDEX IF NOT EXISTS data_source_use_session ON data_source_uses(principal,session,kind);
CREATE INDEX IF NOT EXISTS data_source_use_connection ON data_source_uses(principal,connection_id,kind);
CREATE TABLE IF NOT EXISTS data_source_deliveries (
    principal TEXT NOT NULL,
    artifact_id TEXT NOT NULL,
    manifest_digest TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(principal,artifact_id)
);
