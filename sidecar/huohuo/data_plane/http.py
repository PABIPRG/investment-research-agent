# -*- coding: utf-8 -*-
"""数据平面 HTTP 路由：用户鉴权、脱敏视图与结构化错误。

- principal 恒取实例配置；请求体不得携带身份或会话字段。
- 连接探针结果逐字段脱敏后才持久化与返回；明文密钥只留在 0600 业务库。
- 自定义数据源多态槽在当前版本返回结构化错误码，而不是笼统 500。
"""

from __future__ import annotations

from typing import Any

from ..contracts import Invalid
from ..execution import Missing
from .config import redact_message
from .contracts import SUPPORTED_PROVIDER_KINDS, DataPlaneError, DataRequest

# 仅这三种探针结论会写入健康表；unconfigured 等结论不污染失败计数。
_PERSISTED_HEALTH = ("healthy", "unhealthy", "degraded")


def _exact(body: Any, keys: tuple[str, ...]) -> dict[str, Any]:
    if not isinstance(body, dict) or set(body) != set(keys):
        raise Invalid("请求字段无效")
    return body


def _provider_id(body: dict[str, Any]) -> str:
    provider_id = body.get("provider_id")
    if not isinstance(provider_id, str) or not provider_id.strip():
        raise Invalid("provider_id 必须是非空字符串")
    return provider_id


def _view(registry: Any, principal: str, provider_id: str) -> dict[str, Any] | None:
    return next(
        (item for item in registry.list_providers(principal) if item["provider_id"] == provider_id),
        None,
    )


def _test_connection(handler: Any, registry: Any, principal: str, body: dict[str, Any]) -> None:
    _exact(body, ("provider_id",))
    provider_id = _provider_id(body)
    meta = registry.get_meta(provider_id, principal)
    provider = registry.get_provider(provider_id, principal)
    if meta is None or provider is None:
        raise Invalid("数据源不存在或未接入测试探针")
    config = registry.get_runtime_config(principal, provider_id)
    secrets = [
        config[key]
        for key in sorted(meta.secret_fields())
        if isinstance(config.get(key), str)
    ]
    try:
        raw = provider.check_health(config)
    except Exception as exc:  # noqa: BLE001 - 探针意外异常必须降级为脱敏 unhealthy
        raw = {
            "status": "unhealthy",
            "provider_id": provider_id,
            "error_code": getattr(exc, "code", None) or type(exc).__name__,
            "message": str(exc) or type(exc).__name__,
        }
    if not isinstance(raw, dict):
        raise Invalid("测试探针返回结构无效")
    result = {
        key: redact_message(value, secrets) if isinstance(value, str) else value
        for key, value in raw.items()
    }
    status = result.get("status")
    if status in _PERSISTED_HEALTH:
        current = _view(registry, principal, provider_id)
        failures = int(((current or {}).get("health") or {}).get("consecutive_failures", 0))
        healthy = status == "healthy"
        registry.record_health(
            principal,
            provider_id,
            status=status,
            consecutive_failures=0 if healthy else failures + 1,
            circuit_open_until=0.0,
            last_error_code=None if healthy else result.get("error_code"),
            last_error_message=None if healthy else result.get("message"),
        )
    if status == "healthy":
        gateway = getattr(handler.server, "data_plane_gateway", None)
        if gateway is not None:
            gateway.breaker.record_success(provider_id)
    providers = registry.list_providers(principal)
    updated_view = next((item for item in providers if item["provider_id"] == provider_id), None)
    handler.reply(
        200,
        {
            "result": result,
            "provider": updated_view,
            "providers": providers,
        },
    )


def _invalidate_tool_cache(server: Any, principal: str) -> None:
    tools = getattr(server, "research_tools", None)
    if tools is not None and hasattr(tools, "invalidate_cache"):
        tools.invalidate_cache(principal)


def handle(handler, parts) -> bool:
    if not parts or parts[0] != "data-plane":
        return False
    handler.authorized("user")
    server = handler.server
    principal = server.config["principal"]
    registry = server.data_plane_registry
    cache = server.data_plane_cache
    tail = parts[1:]
    if handler.command == "GET" and tail == ["providers"]:
        handler.reply(
            200,
            {
                "providers": registry.list_providers(principal),
                "cache_stats": cache.stats() if cache is not None else None,
                "supported_kinds": list(SUPPORTED_PROVIDER_KINDS),
            },
        )
        return True
    if handler.command != "POST":
        raise Missing("endpoint not found")
    body = handler.body()
    if tail == ["preferences"]:
        _exact(body, ("updates",))
        registry.update_preferences(principal, body["updates"])
        _invalidate_tool_cache(server, principal)
        handler.reply(200, {"providers": registry.list_providers(principal)})
    elif tail == ["config"]:
        _exact(body, ("provider_id", "patch"))
        updated = registry.save_config(principal, _provider_id(body), body["patch"])
        _invalidate_tool_cache(server, principal)
        handler.reply(
            200, {"provider": updated, "providers": registry.list_providers(principal)}
        )
    elif tail == ["test-connection"]:
        _test_connection(handler, registry, principal, body)
    elif tail == ["custom-providers"]:
        try:
            created = registry.register_custom_provider(principal, body)
        except DataPlaneError as exc:
            handler.reply(
                400,
                {"error": exc.code, "code": exc.code, "detail": exc.message, "details": exc.details},
            )
            return True
        _invalidate_tool_cache(server, principal)
        handler.reply(200, {"provider": created, "providers": registry.list_providers(principal)})
    elif tail == ["custom-providers", "delete"]:
        _exact(body, ("provider_id",))
        registry.delete_custom_provider(principal, _provider_id(body))
        _invalidate_tool_cache(server, principal)
        handler.reply(200, {"providers": registry.list_providers(principal)})
    elif tail == ["cache", "invalidate"]:
        if not isinstance(body, dict) or set(body) - {"symbol", "asset_class", "adjustment"}:
            raise Invalid("缓存失效参数无效")
        symbol = body.get("symbol")
        if not isinstance(symbol, str) or not symbol.strip():
            raise Invalid("缓存失效需要明确的 symbol")
        if cache is None:
            raise Invalid("日线缓存未启用")
        gateway = getattr(server, "data_plane_gateway", None)
        cache_symbol = gateway._cache_symbol(DataRequest("daily_ohlcv", symbol=symbol, principal=principal)) if gateway is not None else symbol
        deleted = cache.invalidate(
            cache_symbol,
            asset_class=body.get("asset_class"),
            adjustment=body.get("adjustment"),
        )
        _invalidate_tool_cache(server, principal)
        handler.reply(200, {"deleted": deleted, "cache_stats": cache.stats()})
    else:
        raise Missing("endpoint not found")
    return True