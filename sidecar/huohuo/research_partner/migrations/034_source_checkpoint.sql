-- The local checkpoint is outside SQLite backups. No secrets or source data.
CREATE TABLE IF NOT EXISTS data_source_checkpoint (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    stamp TEXT NOT NULL,
    epoch TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS data_source_review (
    principal TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    PRIMARY KEY(principal, connection_id)
);
