-- 有界自适应消推：用户显式开启后，分数可参与软消息放行、配额与发送前复核。
-- 硬约束、unknown/error、到期提醒与定时交付不进入自适应降级。

ALTER TABLE contact_decisions ADD COLUMN adaptive_action TEXT NOT NULL DEFAULT '';
ALTER TABLE contact_decisions ADD COLUMN adaptive_score INTEGER;
ALTER TABLE contact_decisions ADD COLUMN adaptive_threshold INTEGER;
ALTER TABLE contact_decisions ADD COLUMN adaptive_version TEXT NOT NULL DEFAULT '';
ALTER TABLE contact_decisions ADD COLUMN adaptive_detail TEXT NOT NULL DEFAULT '{}';

ALTER TABLE notification_queue ADD COLUMN created_at REAL NOT NULL DEFAULT 0;
ALTER TABLE notification_queue ADD COLUMN adaptive_threshold INTEGER;
ALTER TABLE notification_queue ADD COLUMN adaptive_version TEXT NOT NULL DEFAULT '';
ALTER TABLE notification_queue ADD COLUMN adaptive_detail TEXT NOT NULL DEFAULT '{}';

CREATE TABLE notification_adaptive (
    principal TEXT PRIMARY KEY,
    mode TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'shadow', 'enforce')),
    threshold INTEGER NOT NULL DEFAULT 50 CHECK (threshold BETWEEN 0 AND 100),
    min_threshold INTEGER NOT NULL DEFAULT 20 CHECK (min_threshold BETWEEN 0 AND 100),
    max_threshold INTEGER NOT NULL DEFAULT 80 CHECK (max_threshold BETWEEN 0 AND 100),
    daily_cap INTEGER NOT NULL DEFAULT 20 CHECK (daily_cap BETWEEN 1 AND 50),
    weekly_cap INTEGER NOT NULL DEFAULT 100 CHECK (weekly_cap BETWEEN 1 AND 200),
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    last_learned_at TEXT
);

CREATE TABLE notification_feedback (
    feedback_id TEXT PRIMARY KEY,
    principal TEXT NOT NULL,
    decision_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    event TEXT NOT NULL,
    value TEXT NOT NULL DEFAULT '',
    context_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);
CREATE INDEX notification_feedback_owner_time
    ON notification_feedback(principal, created_at DESC);

CREATE TABLE notification_adaptive_audit (
    id INTEGER PRIMARY KEY,
    principal TEXT NOT NULL,
    version INTEGER NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX notification_adaptive_audit_owner_time
    ON notification_adaptive_audit(principal, created_at DESC);
