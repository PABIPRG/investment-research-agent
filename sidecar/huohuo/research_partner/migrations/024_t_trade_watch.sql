-- 低吸提醒触发的做T观察。观察本身不改持仓、不下单，只复用正式价格委托和通知资格。
CREATE TABLE IF NOT EXISTS t_trade_watch (
    watch_id TEXT PRIMARY KEY,
    principal TEXT NOT NULL,
    source_mandate_id TEXT NOT NULL,
    source_revision INTEGER NOT NULL,
    source_decision_id TEXT NOT NULL,
    mandate_id TEXT,
    ticker TEXT NOT NULL,
    name TEXT NOT NULL,
    reference_price REAL NOT NULL,
    surge_percent REAL NOT NULL,
    target_price REAL NOT NULL,
    quantity INTEGER,
    base_quantity INTEGER,
    holding_status TEXT NOT NULL,
    same_day_eligible INTEGER NOT NULL DEFAULT 0,
    suggested_quantity INTEGER,
    window_end REAL NOT NULL,
    window_basis TEXT NOT NULL DEFAULT 'estimated',
    status TEXT NOT NULL CHECK (status IN ('armed', 'triggered', 'expired', 'cancelled', 'failed')),
    detail TEXT NOT NULL DEFAULT '',
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    triggered_at REAL,
    UNIQUE (source_decision_id),
    UNIQUE (mandate_id)
);
CREATE INDEX IF NOT EXISTS ix_t_trade_watch_principal
    ON t_trade_watch(principal, status, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_t_trade_watch_source
    ON t_trade_watch(source_mandate_id, created_at DESC);
