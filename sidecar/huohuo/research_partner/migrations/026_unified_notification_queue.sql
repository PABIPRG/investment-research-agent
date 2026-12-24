-- 统一通知来源：委托、待处理事项、策略成交、进化预案共用一套投递状态机。
ALTER TABLE notification_queue RENAME TO notification_queue_before_unified;
DROP INDEX IF EXISTS notification_queue_priority;
CREATE TABLE notification_queue (
    decision_id TEXT NOT NULL,
    principal TEXT NOT NULL,
    source_kind TEXT NOT NULL CHECK (
        source_kind IN (
            'mandate', 'attention', 'strategy_signal',
            'evolution_preview', 'evolution_applied'
        )
    ),
    source_id TEXT NOT NULL,
    mandate_id TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 0,
    generation INTEGER NOT NULL DEFAULT 0,
    channel TEXT NOT NULL,
    status TEXT NOT NULL,
    eligible_at REAL NOT NULL,
    expires_at REAL NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    detail TEXT NOT NULL DEFAULT '',
    permit_id TEXT,
    updated_at REAL NOT NULL,
    config_revision INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 50,
    priority_version TEXT NOT NULL DEFAULT 'v1',
    priority_detail TEXT NOT NULL DEFAULT '{}',
    created_at REAL NOT NULL DEFAULT 0,
    adaptive_threshold INTEGER,
    adaptive_version TEXT NOT NULL DEFAULT '',
    adaptive_detail TEXT NOT NULL DEFAULT '{}',
    research_decision_id TEXT REFERENCES contact_decisions(decision_id),
    attention_id TEXT REFERENCES notification_attention(id),
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    CHECK (
        (source_kind = 'mandate' AND research_decision_id IS NOT NULL AND attention_id IS NULL)
        OR (source_kind = 'attention' AND attention_id IS NOT NULL AND research_decision_id IS NULL)
        OR (source_kind IN (
            'strategy_signal', 'evolution_preview', 'evolution_applied'
        )
            AND research_decision_id IS NULL AND attention_id IS NULL)
    ),
    PRIMARY KEY(decision_id, channel)
);
INSERT INTO notification_queue(
    decision_id, principal, source_kind, source_id, mandate_id, revision, generation,
    channel, status, eligible_at, expires_at, attempts, detail, permit_id, updated_at,
    config_revision, priority, priority_version, priority_detail, created_at,
    adaptive_threshold, adaptive_version, adaptive_detail, research_decision_id,
    attention_id, title, body
)
SELECT
    decision_id, principal,
    CASE WHEN attention_id IS NOT NULL THEN 'attention' ELSE 'mandate' END,
    COALESCE(attention_id, research_decision_id, decision_id),
    mandate_id, revision, generation, channel, status, eligible_at, expires_at,
    attempts, detail, permit_id, updated_at, config_revision, priority,
    priority_version, priority_detail, created_at, adaptive_threshold,
    adaptive_version, adaptive_detail, research_decision_id, attention_id, '', ''
FROM notification_queue_before_unified;

INSERT OR IGNORE INTO notification_queue(
    decision_id, principal, source_kind, source_id, mandate_id, revision, generation,
    channel, status, eligible_at, expires_at, attempts, detail, permit_id, updated_at,
    config_revision, priority, priority_version, priority_detail, created_at,
    adaptive_threshold, adaptive_version, adaptive_detail, research_decision_id,
    attention_id, title, body
)
SELECT
    'signal:' || q.signal_id, q.principal, 'strategy_signal', q.signal_id, '',
    s.strategy_revision, 0, q.channel, q.status, q.eligible_at, q.expires_at,
    q.attempts, q.detail, q.permit_id, q.updated_at, q.config_revision,
    95, 'unified-v1',
    '{"source":"strategy_signal","adaptive":"bypass","reason":"confirmed_paper_fill"}',
    q.updated_at, NULL, 'v1:bypass',
    '{"action":"bypass","reason":"strategy_signal_hard_event"}',
    NULL, NULL, '', ''
FROM strategy_notification_queue q
JOIN strategy_signals s ON s.id = q.signal_id;

INSERT OR IGNORE INTO notification_receipts(
    decision_id, permit_id, status, detail, created_at, channel
)
SELECT 'signal:' || signal_id, permit_id, status, detail, created_at, channel
FROM strategy_notification_receipts;

DROP TABLE strategy_notification_receipts;
DROP TABLE strategy_notification_queue;
DROP TABLE notification_queue_before_unified;
CREATE INDEX notification_queue_priority
    ON notification_queue(principal, status, priority DESC, eligible_at);
CREATE INDEX notification_queue_source
    ON notification_queue(principal, source_kind, source_id, updated_at);
