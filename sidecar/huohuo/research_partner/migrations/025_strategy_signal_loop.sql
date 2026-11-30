-- 策略研究信号→虚拟持仓→通知的封闭账本；不修改真实投资事实，不执行交易。
CREATE TABLE strategy_positions (
    principal TEXT NOT NULL,
    strategy_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('holding', 'flat')),
    quantity REAL NOT NULL,
    avg_cost REAL,
    entry_date TEXT,
    last_price REAL,
    market_value REAL NOT NULL,
    cash REAL NOT NULL,
    equity REAL NOT NULL,
    signal_intent INTEGER NOT NULL,
    track_from TEXT NOT NULL,
    updated_day TEXT NOT NULL,
    updated_at REAL NOT NULL,
    PRIMARY KEY (principal, strategy_id, symbol)
);

CREATE TABLE strategy_signals (
    id TEXT PRIMARY KEY,
    principal TEXT NOT NULL,
    strategy_id TEXT NOT NULL,
    strategy_revision INTEGER NOT NULL,
    run_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    name TEXT NOT NULL,
    side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
    signal_date TEXT NOT NULL,
    trade_date TEXT NOT NULL,
    price REAL NOT NULL,
    quantity REAL NOT NULL,
    before_quantity REAL NOT NULL,
    after_quantity REAL NOT NULL,
    realized_pnl REAL,
    notification_state TEXT NOT NULL,
    evidence TEXT NOT NULL,
    created_at REAL NOT NULL,
    UNIQUE (principal, strategy_id, symbol, trade_date, side)
);

CREATE INDEX ix_strategy_signals_principal
    ON strategy_signals(principal, created_at DESC);

CREATE TABLE strategy_notification_queue (
    signal_id TEXT NOT NULL REFERENCES strategy_signals(id),
    principal TEXT NOT NULL,
    channel TEXT NOT NULL,
    status TEXT NOT NULL,
    eligible_at REAL NOT NULL,
    expires_at REAL NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    detail TEXT NOT NULL DEFAULT '',
    permit_id TEXT,
    config_revision INTEGER NOT NULL DEFAULT 0,
    updated_at REAL NOT NULL,
    PRIMARY KEY (signal_id, channel)
);

CREATE INDEX ix_strategy_notification_queue_due
    ON strategy_notification_queue(status, eligible_at);

CREATE TABLE strategy_notification_receipts (
    signal_id TEXT NOT NULL,
    principal TEXT NOT NULL,
    channel TEXT NOT NULL,
    permit_id TEXT NOT NULL,
    status TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at REAL NOT NULL
);
