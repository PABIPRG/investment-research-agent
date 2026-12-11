-- V1.5 Phase 1 Track A：策略插件注册表与安装审计。
-- 注意：sqlite_store 迁移按分号逐条执行，本文件不得包含触发器或带内部分号的语句块。
CREATE TABLE IF NOT EXISTS strategy_plugins (
    principal TEXT NOT NULL,
    package_id TEXT NOT NULL,
    version TEXT NOT NULL,
    tier TEXT NOT NULL,
    trust_level TEXT NOT NULL,
    checksum_sha256 TEXT NOT NULL,
    signature TEXT,
    manifest_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'installed',
    installed_at TEXT NOT NULL,
    installed_by_principal TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (principal, package_id, version)
);
CREATE TABLE IF NOT EXISTS strategy_plugin_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    principal TEXT NOT NULL,
    action TEXT NOT NULL,
    package_id TEXT NOT NULL,
    version TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS strategy_plugins_owner ON strategy_plugins(principal, status, package_id);
CREATE INDEX IF NOT EXISTS strategy_plugin_audit_owner ON strategy_plugin_audit(principal, created_at);