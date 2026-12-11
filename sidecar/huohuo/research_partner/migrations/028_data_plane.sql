-- Phase 1 数据平面：数据源注册表、配置、健康与审计。
-- 注意：sqlite_store 迁移按分号逐条执行，本文件不得包含触发器或带内部分号的语句块。
CREATE TABLE IF NOT EXISTS data_source_providers (
    principal TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    provider_kind TEXT NOT NULL DEFAULT 'builtin',
    display_name TEXT NOT NULL,
    tier TEXT NOT NULL DEFAULT 'L1',
    enabled INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 100,
    endpoint_url TEXT,
    custom_spec_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'active',
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (principal, provider_id)
);
CREATE TABLE IF NOT EXISTS data_source_configs (
    principal TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    config TEXT NOT NULL DEFAULT '{}',
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (principal, provider_id)
);
CREATE TABLE IF NOT EXISTS data_source_health (
    principal TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'unknown',
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    circuit_open_until REAL NOT NULL DEFAULT 0,
    last_error_code TEXT,
    last_error_message TEXT,
    last_checked_at TEXT,
    PRIMARY KEY (principal, provider_id)
);
CREATE TABLE IF NOT EXISTS data_source_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    principal TEXT NOT NULL,
    action TEXT NOT NULL,
    provider_id TEXT,
    revision INTEGER NOT NULL DEFAULT 0,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS data_source_audit_owner ON data_source_audit(principal, created_at);
CREATE INDEX IF NOT EXISTS data_source_providers_owner ON data_source_providers(principal, enabled, priority);
-- 本地持久化日线增量缓存；按 (symbol, asset_class, adjustment, trade_date) 严格分键，
-- 复权口径之间绝不混拼，量核验状态随行保存。
CREATE TABLE IF NOT EXISTS market_daily_bars (
    symbol TEXT NOT NULL,
    asset_class TEXT NOT NULL,
    adjustment TEXT NOT NULL,
    trade_date TEXT NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    volume REAL,
    amount REAL,
    provider_id TEXT NOT NULL,
    volume_verified INTEGER NOT NULL DEFAULT 0,
    volume_unit TEXT NOT NULL DEFAULT 'unknown',
    volume_unit_evidence TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (symbol, asset_class, adjustment, trade_date)
);
CREATE INDEX IF NOT EXISTS market_daily_bars_lookup ON market_daily_bars(symbol, asset_class, adjustment, trade_date);