# -*- coding: utf-8 -*-
"""数据源注册表：内置元数据装配、按 principal 的偏好与配置、健康与审计。

- 配置明文只存在 SQLite（0600），对外视图一律经 ``public_config`` 脱敏。
- ``data_source_audit`` 只写脱敏摘要，绝不写原始密文。
- HTTP 自定义源按 principal 装配；MCP 扩展槽继续拒绝执行。
"""

from __future__ import annotations

import json
import re
import time
from datetime import datetime, timezone
from typing import Any, Callable, Iterable

from ..contracts import Invalid, canonical
from ..research_partner.adapters.sqlite_store import SqliteBusinessStore
from .config import (
    is_configured,
    merge_config,
    public_config,
    redact_message,
    validate_provider_kind,
)
from .contracts import (
    PROVIDER_KINDS,
    TIER_LABELS,
    ConfigFieldSpec,
    DataProvider,
    ProviderMeta,
)

# Phase 1 严格限定沪深 A 股与 A 股场内 ETF（含 A 股宽基指数日线）。
BUILTIN_PROVIDER_SPECS: tuple[ProviderMeta, ...] = (
    ProviderMeta(
        provider_id="cninfo",
        display_name="巨潮资讯",
        tier="L0",
        provider_kind="builtin",
        capabilities=("announcements", "company_profile"),
        asset_classes=("a_share",),
        default_enabled=True,
        default_priority=10,
        rate_limit_domain="cninfo",
        description="巨潮资讯公告与公司资料（官方原始披露渠道）。",
        docs_url="http://www.cninfo.com.cn/",
    ),
    ProviderMeta(
        provider_id="baostock",
        display_name="BaoStock",
        tier="L1",
        provider_kind="builtin",
        capabilities=("daily_ohlcv", "index_daily"),
        asset_classes=("a_share", "index"),
        adjustments=("none", "qfq"),
        default_enabled=True,
        default_priority=20,
        rate_limit_domain="baostock",
        description="BaoStock 公开免费证券数据（日线与指数）。",
        docs_url="http://www.baostock.com/",
    ),
    ProviderMeta(
        provider_id="sina_tencent",
        display_name="新浪/腾讯公开行情",
        tier="L1",
        provider_kind="builtin",
        capabilities=("quote_snapshot", "daily_ohlcv", "trading_calendar"),
        asset_classes=("a_share", "etf", "index"),
        adjustments=("none",),
        default_enabled=True,
        default_priority=30,
        rate_limit_domain="sina_tencent",
        description="新浪/腾讯公开行情接口（快照、日线与交易日历）。",
    ),
    ProviderMeta(
        provider_id="akshare",
        display_name="AKShare 聚合公开接口",
        tier="L1",
        provider_kind="builtin",
        capabilities=(
            "daily_ohlcv",
            "quote_snapshot",
            "financial_summary",
            "announcements",
            "company_profile",
            "index_daily",
            "news",
        ),
        asset_classes=("a_share", "etf", "index"),
        adjustments=("none", "qfq", "hfq"),
        default_enabled=True,
        default_priority=40,
        rate_limit_domain="akshare",
        description="AKShare 聚合的公开免费数据接口。",
        docs_url="https://akshare.akfamily.xyz/",
    ),
    ProviderMeta(
        provider_id="tushare_pro",
        display_name="Tushare Pro BYOK",
        tier="L2",
        provider_kind="builtin",
        capabilities=(
            "daily_ohlcv",
            "financial_summary",
            "announcements",
            "trading_calendar",
            "index_daily",
        ),
        asset_classes=("a_share", "etf", "index"),
        adjustments=("none", "qfq", "hfq"),
        default_enabled=False,
        default_priority=15,
        rate_limit_domain="tushare_pro",
        supports_volume_verified=True,
        requires_config=True,
        description="Tushare Pro 数据服务（用户自带 Token；成交量单位经核验）。",
        docs_url="https://tushare.pro/",
        config_schema=(
            ConfigFieldSpec(
                key="token",
                label="API Token",
                field_type="string",
                required=True,
                secret=True,
                placeholder="粘贴 Tushare Pro Token",
                description="仅保存在本地 0600 权限 SQLite 数据库，绝不明文回显",
            ),
            ConfigFieldSpec(
                key="endpoint",
                label="自定义网关地址（可选）",
                field_type="url",
                required=False,
                secret=False,
                default="https://api.tushare.pro",
                placeholder="https://api.tushare.pro",
            ),
        ),
    ),
)

_HEALTH_DEFAULTS: dict[str, Any] = {
    "status": "unknown",
    "consecutive_failures": 0,
    "circuit_open_until": 0.0,
    "last_error_code": None,
    "last_error_message": None,
    "last_checked_at": None,
}


class DataProviderRegistry:
    """数据源注册表；一个实例对应一个业务 SQLite 库。"""

    def __init__(
        self,
        store: SqliteBusinessStore,
        *,
        providers: Iterable[DataProvider] = (),
        clock: Callable[[], float] | None = None,
    ) -> None:
        self.store = store
        if store.path.exists():
            # 与 Notifications 一致：业务库文件收紧为仅属主可读写。
            store.path.chmod(0o600)
        self._clock = clock or time.time
        self._metas: dict[str, ProviderMeta] = {
            meta.provider_id: meta for meta in BUILTIN_PROVIDER_SPECS
        }
        self._instances: dict[str, DataProvider] = {}
        for provider in providers:
            self.register(provider)

    # ── 元数据与实例装配 ────────────────────────────────────────────

    def register(self, provider: DataProvider) -> None:
        """注册适配器实例；元数据以注册表声明为准（同 ID 不覆盖内置元数据）。"""

        meta = provider.meta
        provider_id = getattr(meta, "provider_id", None)
        if not isinstance(provider_id, str) or not provider_id:
            raise Invalid("数据源缺少 provider_id")
        if provider_id not in self._metas:
            self.register_meta(meta)
        else:
            validate_provider_kind(self._metas[provider_id].provider_kind)
        self._instances[provider_id] = provider

    def register_meta(self, meta: ProviderMeta) -> None:
        validate_provider_kind(meta.provider_kind)
        if not isinstance(meta.provider_id, str) or not meta.provider_id:
            raise Invalid("数据源缺少 provider_id")
        if meta.provider_id in self._metas:
            raise Invalid("数据源已存在")
        self._metas[meta.provider_id] = meta

    def _custom(self, principal):
        from .providers.http_custom import build_http_custom_meta, HttpCustomProvider
        result = {}
        if principal is not None:
            for row in self._preference_rows(principal).values():
                if row["provider_kind"] == "http_custom" and row["status"] == "active":
                    spec = json.loads(row["custom_spec_json"])
                    description = spec.pop("_description", "")
                    meta = build_http_custom_meta(row["provider_id"], row["display_name"], row["endpoint_url"], spec, priority=row["priority"], description=description)
                    result[meta.provider_id] = HttpCustomProvider(meta, spec)
        return result

    def get_provider(self, provider_id: str, principal=None) -> DataProvider | None:
        return self._instances.get(provider_id) or self._custom(principal).get(provider_id)

    def get_meta(self, provider_id: str, principal=None) -> ProviderMeta | None:
        if provider_id in self._metas:
            return self._metas[provider_id]
        provider = self._custom(principal).get(provider_id)
        return provider.meta if provider else None

    def metas(self, principal=None) -> list[ProviderMeta]:
        return list(self._metas.values()) + [p.meta for p in self._custom(principal).values()]

    # ── 存储读取 ────────────────────────────────────────────────────

    def _now_iso(self) -> str:
        return datetime.fromtimestamp(self._clock(), timezone.utc).isoformat()

    def _preference_rows(self, principal: str) -> dict[str, dict[str, Any]]:
        rows = self.store._connect().execute(
            "SELECT * FROM data_source_providers WHERE principal = ?", (principal,)
        ).fetchall()
        return {row["provider_id"]: dict(row) for row in rows}

    def _stored_config(self, principal: str, provider_id: str) -> tuple[dict[str, Any], int]:
        row = self.store._connect().execute(
            "SELECT config, revision FROM data_source_configs "
            "WHERE principal = ? AND provider_id = ?",
            (principal, provider_id),
        ).fetchone()
        if row is None:
            return {}, 0
        try:
            config = json.loads(row["config"])
        except (json.JSONDecodeError, TypeError):
            config = {}
        if not isinstance(config, dict):
            config = {}
        return config, int(row["revision"])

    def _health(self, principal: str, provider_id: str) -> dict[str, Any]:
        row = self.store._connect().execute(
            "SELECT status, consecutive_failures, circuit_open_until, last_error_code, "
            "last_error_message, last_checked_at FROM data_source_health "
            "WHERE principal = ? AND provider_id = ?",
            (principal, provider_id),
        ).fetchone()
        if row is None:
            return dict(_HEALTH_DEFAULTS)
        return {
            "status": row["status"],
            "consecutive_failures": int(row["consecutive_failures"]),
            "circuit_open_until": float(row["circuit_open_until"]),
            "last_error_code": row["last_error_code"],
            "last_error_message": row["last_error_message"],
            "last_checked_at": row["last_checked_at"],
        }

    def _audit(
        self,
        principal: str,
        action: str,
        provider_id: str | None,
        revision: int,
        body: str,
    ) -> None:
        # 调用方必须已持有 store.transaction()；body 只能是脱敏后的内容。
        self.store._connect().execute(
            "INSERT INTO data_source_audit(principal, action, provider_id, revision, body, created_at) "
            "VALUES(?, ?, ?, ?, ?, ?)",
            (principal, action, provider_id, revision, body, self._now_iso()),
        )

    # ── 视图 ────────────────────────────────────────────────────────

    def preferences(self, principal: str) -> dict[str, dict[str, Any]]:
        """每个已注册数据源对该 principal 的启用状态与优先级（含默认值）。"""

        rows = self._preference_rows(principal)
        result: dict[str, dict[str, Any]] = {}
        for meta in self.metas(principal):
            provider_id = meta.provider_id
            row = rows.get(provider_id)
            result[provider_id] = {
                "enabled": bool(row["enabled"]) if row else meta.default_enabled,
                "priority": int(row["priority"]) if row else meta.default_priority,
            }
        return result

    def _provider_view(self, principal: str, meta: ProviderMeta) -> dict[str, Any]:
        row = self._preference_rows(principal).get(meta.provider_id)
        config, _config_revision = self._stored_config(principal, meta.provider_id)
        return {
            "provider_id": meta.provider_id,
            "provider_kind": meta.provider_kind,
            "display_name": meta.display_name,
            "tier": meta.tier,
            "tier_label": TIER_LABELS.get(meta.tier, meta.tier),
            "enabled": bool(row["enabled"]) if row else meta.default_enabled,
            "priority": int(row["priority"]) if row else meta.default_priority,
            "endpoint_url": (row["endpoint_url"] if row else None) or meta.endpoint_url,
            "capabilities": list(meta.capabilities),
            "asset_classes": list(meta.asset_classes),
            "adjustments": list(meta.adjustments),
            "supports_volume_verified": meta.supports_volume_verified,
            "requires_config": meta.requires_config,
            "configured": is_configured(meta, config),
            "config_schema": [spec.to_dict() for spec in meta.config_schema],
            "public_config": public_config(meta, config),
            "health": self._health(principal, meta.provider_id),
            "revision": int(row["revision"]) if row else 1,
            "description": meta.description,
            **({"custom_spec": {k: v for k, v in json.loads(row["custom_spec_json"]).items() if k != "_description"}} if meta.provider_kind == "http_custom" and row else {}),
        }

    def list_providers(self, principal: str) -> list[dict[str, Any]]:
        """按 (priority, provider_id) 返回全部数据源视图；绝不含原始 secret。"""

        views = [self._provider_view(principal, meta) for meta in self.metas(principal)]
        views.sort(key=lambda item: (item["priority"], item["provider_id"]))
        return views

    # ── 偏好与配置写入 ──────────────────────────────────────────────

    def update_preferences(
        self, principal: str, updates: list[dict[str, Any]]
    ) -> list[dict[str, Any]]:
        """批量更新启用状态与优先级；校验失败整体回滚，审计只记脱敏摘要。"""

        if not isinstance(updates, list) or not updates:
            raise Invalid("请提供至少一项数据源偏好更新")
        with self.store.transaction():
            prefs = self._preference_rows(principal)
            revisions: dict[str, int] = {}
            changed: list[str] = []
            seen: set[str] = set()
            for update in updates:
                if not isinstance(update, dict):
                    raise Invalid("偏好更新项必须为对象")
                provider_id = update.get("provider_id")
                meta = self.get_meta(provider_id, principal) if isinstance(provider_id, str) else None
                if meta is None:
                    raise Invalid("数据源不存在")
                if provider_id in seen:
                    raise Invalid("单次更新不能重复包含同一数据源")
                seen.add(provider_id)
                if set(update) - {"provider_id", "enabled", "priority"}:
                    raise Invalid("偏好更新包含未知字段")
                row = prefs.get(provider_id)
                enabled = bool(row["enabled"]) if row else meta.default_enabled
                priority = int(row["priority"]) if row else meta.default_priority
                if "enabled" in update:
                    value = update["enabled"]
                    if type(value) is not bool:
                        raise Invalid("enabled 必须为布尔值")
                    if (
                        value
                        and meta.requires_config
                        and not is_configured(meta, self._stored_config(principal, provider_id)[0])
                    ):
                        raise Invalid(f"{meta.display_name} 尚未完成配置，不能启用")
                    enabled = value
                if "priority" in update:
                    value = update["priority"]
                    if type(value) is not int or not 1 <= value <= 1000:
                        raise Invalid("优先级必须在 1 到 1000 之间")
                    priority = value
                revision = revisions.get(provider_id, (int(row["revision"]) + 1) if row else 1)
                revisions[provider_id] = revision
                self.store._connect().execute(
                    "INSERT INTO data_source_providers("
                    "principal, provider_id, provider_kind, display_name, tier, enabled, "
                    "priority, endpoint_url, custom_spec_json, status, revision, updated_at"
                    ") VALUES(?,?,?,?,?,?,?,?,?,?,?,?) "
                    "ON CONFLICT(principal, provider_id) DO UPDATE SET "
                    "enabled=excluded.enabled, priority=excluded.priority, "
                    "revision=excluded.revision, updated_at=excluded.updated_at",
                    (
                        principal,
                        provider_id,
                        meta.provider_kind,
                        meta.display_name,
                        meta.tier,
                        int(enabled),
                        priority,
                        meta.endpoint_url,
                        "{}",
                        "active",
                        revision,
                        self._now_iso(),
                    ),
                )
                self._audit(
                    principal,
                    "preferences_update",
                    provider_id,
                    revision,
                    canonical({"enabled": enabled, "priority": priority}),
                )
                changed.append(provider_id)
        views = [self._provider_view(principal, self.get_meta(pid, principal)) for pid in dict.fromkeys(changed)]
        views.sort(key=lambda item: (item["priority"], item["provider_id"]))
        return views

    def save_config(
        self, principal: str, provider_id: str, patch: dict[str, Any]
    ) -> dict[str, Any]:
        """校验并合并配置；审计只写 public_config 脱敏视图。"""

        meta = self.get_meta(provider_id, principal)
        if meta is None:
            raise Invalid("数据源不存在")
        validate_provider_kind(meta.provider_kind)
        with self.store.transaction():
            config, revision = self._stored_config(principal, provider_id)
            merged = merge_config(meta, config, patch)
            new_revision = revision + 1
            self.store._connect().execute(
                "INSERT INTO data_source_configs(principal, provider_id, config, revision, updated_at) "
                "VALUES(?,?,?,?,?) "
                "ON CONFLICT(principal, provider_id) DO UPDATE SET "
                "config=excluded.config, revision=excluded.revision, updated_at=excluded.updated_at",
                (principal, provider_id, canonical(merged), new_revision, self._now_iso()),
            )
            self._audit(
                principal,
                "config_update",
                provider_id,
                new_revision,
                canonical(public_config(meta, merged)),
            )
            if meta.requires_config and not is_configured(meta, merged):
                self.store._connect().execute(
                    "INSERT INTO data_source_health("
                    "principal, provider_id, status, consecutive_failures, circuit_open_until, "
                    "last_error_code, last_error_message) VALUES(?,?, 'unknown',0,0.0,NULL,NULL) "
                    "ON CONFLICT(principal, provider_id) DO UPDATE SET "
                    "status='unknown', consecutive_failures=0, circuit_open_until=0.0, "
                    "last_error_code=NULL, last_error_message=NULL",
                    (principal, provider_id),
                )
                pref_row = self._preference_rows(principal).get(provider_id)
                if pref_row and bool(pref_row["enabled"]):
                    next_pref_rev = int(pref_row["revision"]) + 1
                    self.store._connect().execute(
                        "UPDATE data_source_providers SET enabled=0, revision=?, updated_at=? "
                        "WHERE principal=? AND provider_id=?",
                        (next_pref_rev, self._now_iso(), principal, provider_id),
                    )
        return self._provider_view(principal, meta)

    def get_runtime_config(self, principal: str, provider_id: str) -> dict[str, Any]:
        """仅供 sidecar 内部执行链路读取明文配置；绝不暴露给外部 API。"""

        if self.get_meta(provider_id, principal) is None:
            raise Invalid("数据源不存在")
        return self._stored_config(principal, provider_id)[0]

    def record_health(
        self,
        principal: str,
        provider_id: str,
        *,
        status: str,
        consecutive_failures: int = 0,
        circuit_open_until: float = 0.0,
        last_error_code: str | None = None,
        last_error_message: str | None = None,
    ) -> dict[str, Any]:
        """持久化健康快照；错误消息先按该数据源的秘密字段脱敏。"""

        meta = self.get_meta(provider_id, principal)
        if meta is None:
            raise Invalid("数据源不存在")
        config = self._stored_config(principal, provider_id)[0]
        secrets = [
            config[key]
            for key in sorted(meta.secret_fields())
            if isinstance(config.get(key), str)
        ]
        message = redact_message(last_error_message, secrets) if last_error_message else None
        with self.store.transaction():
            self.store._connect().execute(
                "INSERT INTO data_source_health("
                "principal, provider_id, status, consecutive_failures, circuit_open_until, "
                "last_error_code, last_error_message, last_checked_at"
                ") VALUES(?,?,?,?,?,?,?,?) "
                "ON CONFLICT(principal, provider_id) DO UPDATE SET "
                "status=excluded.status, consecutive_failures=excluded.consecutive_failures, "
                "circuit_open_until=excluded.circuit_open_until, "
                "last_error_code=excluded.last_error_code, "
                "last_error_message=excluded.last_error_message, "
                "last_checked_at=excluded.last_checked_at",
                (
                    principal,
                    provider_id,
                    status,
                    int(consecutive_failures),
                    float(circuit_open_until),
                    last_error_code,
                    message,
                    self._now_iso(),
                ),
            )
        return self._health(principal, provider_id)

    # ── 自定义数据源────────────────────────────

    def register_custom_provider(
        self, principal: str, spec: dict[str, Any]
    ) -> dict[str, Any]:
        from .providers.http_custom import normalize_custom_http_spec, validate_custom_endpoint_url, build_http_custom_meta
        if not isinstance(spec, dict):
            raise Invalid("自定义数据源规格必须为对象")
        kind = spec.get("provider_kind")
        if kind == "mcp":
            validate_provider_kind(kind)
        if kind != "http_custom":
            raise Invalid("只能注册自定义 HTTP 数据源")
        if set(spec) - {"provider_kind", "provider_id", "display_name", "endpoint_url", "custom_spec", "priority", "description"}:
            raise Invalid("自定义数据源包含未知字段")
        pid, name = spec.get("provider_id"), spec.get("display_name")
        if not isinstance(pid, str) or not re.fullmatch(r"[a-z][a-z0-9_.-]{1,63}", pid) or self.get_meta(pid, principal):
            raise Invalid("数据源 ID 无效或已存在")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 60:
            raise Invalid("展示名称应为 1..60 字")
        custom = normalize_custom_http_spec(spec.get("custom_spec"))
        endpoint = validate_custom_endpoint_url(spec.get("endpoint_url"), allow_local_network=custom["transport"]["allow_local_network"])
        priority, description = spec.get("priority", 60), spec.get("description", "")
        if type(priority) is not int or not 1 <= priority <= 1000 or not isinstance(description, str) or len(description)>200:
            raise Invalid("优先级或描述无效")
        meta = build_http_custom_meta(pid, name.strip(), endpoint, custom, priority=priority, description=description)
        with self.store.transaction():
            self.store._connect().execute(
                "INSERT INTO data_source_providers(principal, provider_id, provider_kind, display_name, tier, enabled, priority, endpoint_url, custom_spec_json, status, revision, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (principal, pid, kind, meta.display_name, "L2", int(meta.default_enabled), priority, endpoint, canonical({**custom, "_description": description}), "active", 1, self._now_iso()))
            self._audit(principal, "provider_register", pid, 1, canonical({"provider_id": pid, "provider_kind": kind}))
        return self._provider_view(principal, meta)

    def delete_custom_provider(self, principal: str, provider_id: str) -> None:
        """删除自定义数据源记录；内置数据源禁止删除。"""

        meta = self.get_meta(provider_id, principal)
        if meta is None:
            raise Invalid("数据源不存在")
        if meta.provider_kind == "builtin":
            raise Invalid("内置数据源不能删除")
        with self.store.transaction():
            deleted = False
            for table in ("data_source_providers", "data_source_configs", "data_source_health"):
                cursor = self.store._connect().execute(
                    f"DELETE FROM {table} WHERE principal = ? AND provider_id = ?",
                    (principal, provider_id),
                )
                deleted = deleted or cursor.rowcount > 0
            if not deleted:
                raise Invalid("自定义数据源记录不存在")
            self._audit(
                principal,
                "provider_delete",
                provider_id,
                0,
                canonical({"provider_id": provider_id, "provider_kind": meta.provider_kind}),
            )