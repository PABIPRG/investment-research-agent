"""声明式 HTTP JSON 数据源；传输与响应映射可独立测试。"""
from __future__ import annotations
import ipaddress
import json
import re
import socket
import time
import string
from datetime import date, timedelta
from typing import Any, Callable
from urllib.parse import urlsplit, urlunsplit, urlencode, parse_qsl, urljoin, quote, quote_plus
from urllib.request import Request, build_opener, HTTPRedirectHandler, ProxyHandler
from ...contracts import Invalid
from ..contracts import (CAPABILITIES, ASSET_CLASSES, ADJUSTMENTS, ConfigFieldSpec,
                        ProviderMeta, DataResponse, DataRequest, ProviderUnavailableError)
from ..config import redact_message
from .common import normalize_ohlcv_records

MAX_RESPONSE_BYTES = 2_000_000

def _safe_message(message, secrets):
    # 既有脱敏器跳过短字符串；自定义密钥还需覆盖短密钥及 URL 编码。
    result = redact_message(message, secrets)
    for secret in secrets:
        if isinstance(secret, str) and secret:
            for value in sorted({secret, quote(secret, safe=""), quote_plus(secret)}, key=len, reverse=True):
                result = result.replace(value, "***")
    return result

def validate_custom_endpoint_url(url: str, *, allow_local_network: bool = False, resolver=socket.getaddrinfo) -> str:
    try:
        if not isinstance(url, str) or any(c.isspace() or ord(c) < 32 for c in url):
            raise ValueError()
        parts = urlsplit(url)
        if parts.scheme not in (("http", "https") if allow_local_network else ("https",)) or not parts.hostname or parts.username is not None or parts.password is not None or parts.fragment:
            raise ValueError()
        port = parts.port or (443 if parts.scheme == "https" else 80)
        try:
            addresses = [ipaddress.ip_address(parts.hostname)]
        except ValueError:
            if resolver is None:
                # Registration is local. Resolve and check all addresses again at request time.
                return url
            addresses = [ipaddress.ip_address(row[4][0]) for row in resolver(parts.hostname, port, type=socket.SOCK_STREAM)]
        if not addresses:
            raise ValueError()
        for address in addresses:
            address = getattr(address, "ipv4_mapped", None) or address
            if address.is_link_local or address.is_multicast or address.is_unspecified or (not allow_local_network and (address.is_private or address.is_loopback or address.is_reserved)):
                raise ValueError()
    except Exception as exc:
        raise Invalid("接口地址无效：请使用安全的 HTTPS 公网地址；本地服务需显式允许本地网络，元数据地址始终禁止") from None
    return url

def _strings(value, name, choices, nonempty=True):
    if not isinstance(value, list) or (nonempty and not value) or any(not isinstance(v, str) or v not in choices for v in value):
        raise Invalid(f"{name} 配置无效")
    return list(dict.fromkeys(value))

def _mapping(value, name):
    if not isinstance(value, dict) or len(value) > 20 or any(not isinstance(k, str) or not k.strip() or len(k) > 120 or not isinstance(v, str) or not v.strip() or len(v) > 500 or any(ord(c)<32 for c in k+v) for k,v in value.items()):
        raise Invalid(f"{name} 必须为最多 20 项的短字符串映射")
    return dict(value)

def normalize_custom_http_spec(spec: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(spec, dict) or set(spec) - {"capabilities", "asset_classes", "adjustments", "records_path", "field_map", "transport"}:
        raise Invalid("自定义规格字段无效")
    caps = _strings(spec.get("capabilities"), "capabilities",
                    tuple(c for c in CAPABILITIES if c not in ("sector_membership", "intraday_ohlcv")))
    assets = _strings(spec.get("asset_classes", ["a_share"]), "asset_classes", ASSET_CLASSES)
    adjustments = _strings(spec.get("adjustments", ["none"]), "adjustments", ADJUSTMENTS, "daily_ohlcv" in caps)
    path = spec.get("records_path", "")
    if not isinstance(path, str) or len(path)>120 or (path and not re.fullmatch(r"[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*", path)):
        raise Invalid("records_path 必须为点分字段路径")
    t = spec.get("transport", {})
    defaults = dict(method="GET", auth_type="none", auth_name="Authorization", query_params={}, health_path="", timeout_sec=10, allow_local_network=False)
    if not isinstance(t, dict) or set(t)-set(defaults):
        raise Invalid("transport 配置无效")
    t = {**defaults, **t}
    if t["method"] not in ("GET", "POST") or t["auth_type"] not in ("none", "bearer", "header", "query"):
        raise Invalid("请求方法或认证类型无效")
    if not isinstance(t["auth_name"], str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", t["auth_name"]):
        raise Invalid("认证字段名称无效")
    if t["auth_type"] in ("header", "query") and "auth_name" not in spec.get("transport", {}):
        raise Invalid("请填写认证字段名称")
    t["query_params"] = _mapping(t["query_params"], "query_params")
    allowed = {"symbol", "start_date", "end_date", "adjustment", "capability", "asset_class"}
    try:
        for value in t["query_params"].values():
            for _, field, fmt, conversion in string.Formatter().parse(value):
                if field is not None and (field not in allowed or fmt or conversion):
                    raise ValueError()
    except ValueError:
        raise Invalid("查询参数含无效占位符") from None
    hp = t["health_path"]
    if not isinstance(hp, str) or (hp and (not hp.startswith(("/", "?")) or hp.startswith("//"))) or urlsplit(hp).netloc or urlsplit(hp).scheme or "\\" in hp or any(ord(c)<33 for c in hp):
        raise Invalid("健康检查只允许相对路径或查询串")
    if type(t["allow_local_network"]) is not bool or type(t["timeout_sec"]) not in (int,float) or not 1 <= t["timeout_sec"] <= 30:
        raise Invalid("超时应为 1..30 秒，本地网络开关须为布尔值")
    return dict(capabilities=caps, asset_classes=assets, adjustments=adjustments, records_path=path, field_map=_mapping(spec.get("field_map", {}), "field_map"), transport=t)

def extract_records(payload: Any, records_path: str) -> list[dict[str, Any]]:
    for key in records_path.split(".") if records_path else ():
        if not isinstance(payload, dict) or key not in payload:
            raise Invalid("响应中找不到记录路径")
        payload = payload[key]
    if not isinstance(payload, list) or any(not isinstance(row, dict) for row in payload):
        raise Invalid("响应记录必须为对象数组")
    return [dict(row) for row in payload]

def apply_field_map(records, field_map):
    return [{field_map.get(key, key): value for key, value in row.items()} for row in records]

def build_http_custom_meta(provider_id, display_name, endpoint_url, custom_spec, *, priority=60, description=""):
    spec = normalize_custom_http_spec(custom_spec)
    auth = spec["transport"]["auth_type"] != "none"
    return ProviderMeta(provider_id=provider_id, display_name=display_name, endpoint_url=endpoint_url, provider_kind="http_custom", tier="L2", capabilities=tuple(spec["capabilities"]), asset_classes=tuple(spec["asset_classes"]), adjustments=tuple(spec["adjustments"]), default_priority=priority, description=description, rate_limit_domain=provider_id, supports_volume_verified=False, requires_config=auth, default_enabled=not auth, config_schema=(ConfigFieldSpec(key="api_key", label="认证密钥 / Token", required=True, secret=True, placeholder="粘贴接口 Token 或 API Key", description="仅写入本实例 0600 业务库，绝不回显"),) if auth else ())

class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise Invalid("自定义接口禁止重定向")

class HttpCustomProvider:
    def __init__(self, meta: ProviderMeta, custom_spec: dict[str, Any], *, transport: Callable | None = None, clock=None, resolver=socket.getaddrinfo):
        self.meta = meta
        self.custom_spec = normalize_custom_http_spec(custom_spec)
        self._transport = transport or self._http
        self._clock = clock or time.monotonic
        self._resolver = resolver

    @staticmethod
    def _http(url, *, method, headers, body, timeout):
        with build_opener(ProxyHandler({}), _NoRedirect()).open(Request(url, data=body, headers=headers, method=method), timeout=timeout) as response:
            return response.status, response.read(MAX_RESPONSE_BYTES+1), dict(response.headers)

    def _request(self, request, config, health=False):
        t = self.custom_spec["transport"]
        key = config.get("api_key", "")
        try:
            if self.meta.requires_config and not key:
                raise Invalid("尚未配置认证密钥")
            url = self.meta.endpoint_url
            from ..transport import before_custom, custom_endpoint_allowed
            if not custom_endpoint_allowed(url):
                raise Invalid("请改用内置来源或去掉地址所带的参数")
            if health and t["health_path"]:
                url = urljoin(url, t["health_path"])
            validate_custom_endpoint_url(url, allow_local_network=t["allow_local_network"], resolver=self._resolver)
            values = {k: getattr(request,k) or "" for k in ("symbol", "start_date", "end_date", "adjustment", "capability", "asset_class")}
            params = {} if health else {k: v.format(**values) for k,v in t["query_params"].items()}
            headers = {"Accept": "application/json"}
            if t["auth_type"] == "bearer": headers["Authorization"] = "Bearer " + key
            elif t["auth_type"] == "header": headers[t["auth_name"]] = key
            elif t["auth_type"] == "query":
                p = urlsplit(url)
                url = urlunsplit((p.scheme, p.netloc, p.path, urlencode(parse_qsl(p.query)+[(t["auth_name"], key)]), ""))
            body = None
            if t["method"] == "POST" and not health:
                body = json.dumps(params).encode()
                headers["Content-Type"] = "application/json"
            else:
                p = urlsplit(url)
                url = urlunsplit((p.scheme,p.netloc,p.path,urlencode(parse_qsl(p.query)+list(params.items())),""))
            before_custom(self.meta.provider_id)
            status, data, _ = self._transport(url, method="GET" if health else t["method"], headers=headers, body=body, timeout=t["timeout_sec"])
            if status != 200: raise Invalid(f"接口返回 HTTP {status}，要求 HTTP 200 且禁止重定向")
            if len(data)>MAX_RESPONSE_BYTES: raise Invalid("接口响应超过大小限制")
            return json.loads(data)
        except Exception as exc:
            raise ProviderUnavailableError("自定义接口请求失败：" + _safe_message(str(exc), [key]), code="HTTP_CUSTOM_REQUEST_FAILED", provider_id=self.meta.provider_id) from None

    def fetch(self, request, config):
        if request.capability not in self.meta.capabilities or request.asset_class not in self.meta.asset_classes or request.adjustment not in self.meta.adjustments or request.requires_volume_verified:
            raise ProviderUnavailableError("自定义源不支持请求的能力或数据口径", provider_id=self.meta.provider_id)
        try:
            records = apply_field_map(extract_records(self._request(request, config), self.custom_spec["records_path"]), self.custom_spec["field_map"])
            if request.capability in ("daily_ohlcv", "index_daily"):
                records = normalize_ohlcv_records(records, start_date=request.start_date, end_date=request.end_date)
            return DataResponse(provider_id=self.meta.provider_id, tier="L2", capability=request.capability, records=records, symbol=request.symbol, asset_class=request.asset_class, adjustment=request.adjustment, volume_verified=False, volume_unit="unknown", source_endpoint=self.meta.endpoint_url)
        except Exception as exc:
            raise ProviderUnavailableError("自定义接口数据无效：" + _safe_message(str(exc), [config.get("api_key", "")]), code="HTTP_CUSTOM_REQUEST_FAILED", provider_id=self.meta.provider_id) from None

    def check_health(self, config):
        if self.meta.requires_config and not config.get("api_key"):
            return dict(status="unconfigured", provider_id=self.meta.provider_id, error_code="HTTP_CUSTOM_NOT_CONFIGURED", message="尚未配置认证密钥")
        started = self._clock()
        today = date.today()
        request = DataRequest(capability=self.meta.capabilities[0], symbol="600519", asset_class=self.meta.asset_classes[0], adjustment=self.meta.adjustments[0] if self.meta.adjustments else "none", start_date=(today-timedelta(days=14)).isoformat(), end_date=today.isoformat())
        try:
            payload = self._request(request, config, health=bool(self.custom_spec["transport"]["health_path"]))
            if not self.custom_spec["transport"]["health_path"]: extract_records(payload, self.custom_spec["records_path"])
            return dict(status="healthy", provider_id=self.meta.provider_id, latency_ms=round(max(0.0, (self._clock() - started) * 1000), 2), message="接口连接正常")
        except Exception as exc:
            return dict(status="unhealthy", provider_id=self.meta.provider_id, latency_ms=round(max(0.0, (self._clock() - started) * 1000), 2), error_code="HTTP_CUSTOM_REQUEST_FAILED", message=_safe_message(str(exc), [config.get("api_key", "")]))
