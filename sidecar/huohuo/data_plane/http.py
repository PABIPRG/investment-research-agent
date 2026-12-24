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
from .contracts import SUPPORTED_PROVIDER_KINDS, DataPlaneError, DataRequest
from .verification import verify


def _exact(body: Any, keys: tuple[str, ...]) -> dict[str, Any]:
    if not isinstance(body, dict) or set(body) != set(keys):
        raise Invalid("请求字段无效")
    return body


def _provider_id(body: dict[str, Any]) -> str:
    provider_id = body.get("provider_id")
    if not isinstance(provider_id, str) or not provider_id.strip():
        raise Invalid("provider_id 必须是非空字符串")
    return provider_id


def _state(server, principal):
    registry, cache = server.data_plane_registry, server.data_plane_cache
    with registry.store.read_snapshot():
        view = registry.connections.view(principal)
        return {**view, "providers": registry.list_providers(principal),
                "cache_stats": cache.stats() if cache is not None else None,
                "supported_kinds": list(SUPPORTED_PROVIDER_KINDS)}


def _legacy_account(registry, principal, body):
    cid = _provider_id(body)
    if registry.connections.get(principal,cid).adapter_id != cid:
        raise Invalid("请使用当前版本的连接设置")
    return cid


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
        handler.reply(200, _state(server,principal))
        return True
    if handler.command != "POST":
        raise Missing("endpoint not found")
    body = handler.body()
    if tail == ["agreements"]:
        from .agreements import command
        result = command(registry,principal,body,deliverables=getattr(server,"deliverables",None))
        if body.get("action") == "commit":
            _invalidate_tool_cache(server,principal)
        handler.reply(200,result)
    elif tail == ["connections"]:
        if isinstance(body,dict) and body.get("action") == "verify":
            receipt = verify(server.data_plane_gateway,principal,body)
        else:
            receipt = registry.connections.command(principal,body)
            _invalidate_tool_cache(server,principal)
        handler.reply(200,{"result":receipt, **_state(server,principal)})
    elif tail == ["preferences"]:
        _exact(body, ("updates",))
        if not isinstance(body["updates"], list) or not all(isinstance(u,dict) for u in body["updates"]):
            raise Invalid("偏好设置无效")
        for update in body["updates"]:
            _legacy_account(registry,principal,update)
        registry.update_preferences(principal, body["updates"])
        _invalidate_tool_cache(server, principal)
        handler.reply(200, {"providers": registry.list_providers(principal)})
    elif tail == ["config"]:
        _exact(body, ("provider_id", "patch"))
        updated = registry.save_config(principal, _legacy_account(registry,principal,body), body["patch"])
        _invalidate_tool_cache(server, principal)
        handler.reply(
            200, {"provider": updated, "providers": registry.list_providers(principal)}
        )
    elif tail == ["test-connection"]:
        raise Invalid("请在资料源中确认本次检测的市场、能力、实际来源和样本")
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
