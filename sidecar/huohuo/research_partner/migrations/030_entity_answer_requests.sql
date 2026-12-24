-- Scope native answer retries to the actual user, session and immutable list.
-- Only the fingerprint is needed. Always project currently valid receipts.
CREATE TABLE entity_answer_requests (
 snapshot_id TEXT NOT NULL REFERENCES entity_snapshots(id) ON DELETE CASCADE,
 source_call TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 PRIMARY KEY(snapshot_id, source_call)
);
