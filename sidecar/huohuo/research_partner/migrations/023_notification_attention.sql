CREATE TABLE notification_attention (
    id TEXT PRIMARY KEY, principal TEXT NOT NULL, source_key TEXT NOT NULL,
    source_token TEXT NOT NULL, source_kind TEXT NOT NULL,
    mandate_id TEXT, revision INTEGER, generation INTEGER, execution_id TEXT,
    session_id TEXT, interaction_id TEXT, kind TEXT NOT NULL,
    title TEXT NOT NULL, body TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','resolved','ignored','expired')),
    seen_at REAL, snooze_until REAL, round INTEGER NOT NULL DEFAULT 0,
    source_checked_at REAL NOT NULL, created_at REAL NOT NULL, updated_at REAL NOT NULL
);
CREATE INDEX notification_attention_pending ON notification_attention(principal,status,created_at,id);
CREATE INDEX notification_attention_source ON notification_attention(principal,source_key,created_at);
CREATE TABLE notification_response_commands (
    principal TEXT NOT NULL, request_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
    receipt TEXT NOT NULL, PRIMARY KEY(principal,request_key)
);
CREATE TABLE notification_app_responses (
    principal TEXT NOT NULL, notification_id TEXT NOT NULL, seen_at REAL NOT NULL,
    PRIMARY KEY(principal,notification_id)
);
CREATE TABLE notification_app_prompts (
    decision_id TEXT PRIMARY KEY REFERENCES contact_decisions(decision_id),
    principal TEXT NOT NULL
);
-- 同一 outbox 承接研究决定和待处理事项；原研究外键保留在 research_decision_id。
ALTER TABLE notification_queue RENAME TO notification_queue_research;
CREATE TABLE notification_queue (
    decision_id TEXT NOT NULL, principal TEXT NOT NULL, mandate_id TEXT NOT NULL,
    revision INTEGER NOT NULL, generation INTEGER NOT NULL, channel TEXT NOT NULL,
    status TEXT NOT NULL, eligible_at REAL NOT NULL, expires_at REAL NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, detail TEXT NOT NULL DEFAULT '', permit_id TEXT,
    updated_at REAL NOT NULL, config_revision INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 50, priority_version TEXT NOT NULL DEFAULT 'v1',
    priority_detail TEXT NOT NULL DEFAULT '{}',
    created_at REAL NOT NULL DEFAULT 0, adaptive_threshold INTEGER,
    adaptive_version TEXT NOT NULL DEFAULT '', adaptive_detail TEXT NOT NULL DEFAULT '{}',
    research_decision_id TEXT REFERENCES contact_decisions(decision_id),
    attention_id TEXT REFERENCES notification_attention(id),
    CHECK ((research_decision_id IS NOT NULL) != (attention_id IS NOT NULL)),
    PRIMARY KEY(decision_id,channel)
);
INSERT INTO notification_queue SELECT q.*,q.decision_id,NULL FROM notification_queue_research q;
DROP TABLE notification_queue_research;
CREATE INDEX notification_queue_priority ON notification_queue(principal,status,priority DESC,eligible_at);
