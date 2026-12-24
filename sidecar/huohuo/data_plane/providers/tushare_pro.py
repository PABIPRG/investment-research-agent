# -*- coding: utf-8 -*-
"""Tushare Pro BYOK 适配器（L2）：纯标准库 HTTP JSON 协议，零第三方 SDK。

安全不变量：
- ``token`` 只允许出现在 POST JSON body 的 ``"token"`` 字段，绝不出现在 URL、
  异常消息、``source_endpoint``、``raw_meta``、``warnings`` 或 ``check_health``
  返回值中；
- 上游错误一律映射为结构化错误码，消息经 ``redact_message`` 脱敏后才抛出；
- 复权因子缺失或非正时 Fail-Closed，绝不混拼未复权价格；
- 成交量/成交额单位严格换算：``vol``（手）×100 → 股，``amount``（千元）×1000 → 元。
"""

from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any, Callable

from ..config import redact_message
from ..contracts import (
    ContractMismatchError,
    DataRequest,
    DataResponse,
    ProviderUnavailableError,
)
from .common import builtin_meta, clean_number, parse_day

__all__ = ["TushareProProvider", "to_ts_code"]

class _StopRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _open_endpoint(request, *, timeout):
    return urllib.request.build_opener(_StopRedirect()).open(request, timeout=timeout)


_PROVIDER_ID = "tushare_pro"
_DEFAULT_ENDPOINT = "https://api.tushare.pro"

# Phase 1 严格限定沪深 A 股、场内 ETF 与沪深宽基指数；
# 北交所（.BJ）、港股（.HK）、美股（.US）等一律拒绝。
_A_SHARE_SH_PREFIXES = ("600", "601", "603", "605", "688", "689")
_A_SHARE_SZ_PREFIXES = ("000", "001", "002", "003", "300", "301")
_ETF_SH_PREFIXES = ("50", "51", "52", "56", "58")
_ETF_SZ_PREFIXES = ("15", "16")

_ALLOWED_SUFFIXES = ("SH", "SZ")
_PRICE_KEYS = ("open", "high", "low", "close")


def _exchange_for(code: str, asset_class: str) -> str | None:
    """按 6 位代码主体与资产类别推断交易所后缀；不符合规则返回 None。"""

    if asset_class == "a_share":
        if code.startswith(_A_SHARE_SH_PREFIXES):
            return "SH"
        if code.startswith(_A_SHARE_SZ_PREFIXES):
            return "SZ"
        return None
    if asset_class == "etf":
        if code.startswith(_ETF_SH_PREFIXES):
            return "SH"
        if code.startswith(_ETF_SZ_PREFIXES):
            return "SZ"
        return None
    if asset_class == "index":
        if code.startswith("000"):
            return "SH"
        if code.startswith("399"):
            return "SZ"
    return None


def to_ts_code(symbol: str, asset_class: str) -> str:
    """把沪深证券代码规范化为 Tushare ``ts_code``（如 ``600519.SH``）。

    接受裸 6 位代码或已带 ``.SH``/``.SZ`` 后缀（大小写不敏感，统一转大写）；
    其他后缀（``.BJ``/``.HK``/``.US`` 等）、非 6 位数字代码、与规则不一致的
    交易所、未知资产类别一律抛出 ``ContractMismatchError``。
    """

    if not isinstance(symbol, str):
        raise ContractMismatchError(
            "Tushare Pro 需要字符串证券代码", provider_id=_PROVIDER_ID
        )
    text = symbol.strip()
    if not text:
        raise ContractMismatchError(
            "Tushare Pro 需要明确的证券代码", provider_id=_PROVIDER_ID
        )
    body = text
    suffix: str | None = None
    if "." in text:
        body, _, raw_suffix = text.partition(".")
        suffix = raw_suffix.upper()
        if suffix not in _ALLOWED_SUFFIXES:
            raise ContractMismatchError(
                f"Tushare Pro 仅支持沪深代码，拒绝后缀 {raw_suffix}",
                provider_id=_PROVIDER_ID,
            )
    if len(body) != 6 or not all("0" <= ch <= "9" for ch in body):
        raise ContractMismatchError(
            f"无法识别的证券代码: {symbol}", provider_id=_PROVIDER_ID
        )
    exchange = _exchange_for(body, asset_class)
    if exchange is None:
        raise ContractMismatchError(
            f"Tushare Pro 不支持资产类别 {asset_class} 的代码 {symbol}",
            provider_id=_PROVIDER_ID,
        )
    if suffix is not None and suffix != exchange:
        raise ContractMismatchError(
            f"代码 {symbol} 与规则要求的交易所 {exchange} 不一致",
            provider_id=_PROVIDER_ID,
        )
    return f"{body}.{exchange}"


def _compact_day(value: Any) -> str | None:
    """``YYYY-MM-DD``（或 8 位日期）→ Tushare 的 ``YYYYMMDD``；无法识别返回 None。"""

    day = parse_day(value)
    return day.replace("-", "") if day is not None else None


def _window_params(request: DataRequest, params: dict[str, Any]) -> dict[str, Any]:
    """把请求窗口追加为 Tushare 日期参数（``YYYYMMDD``）；无法识别则不追加。"""

    start = _compact_day(request.start_date)
    end = _compact_day(request.end_date)
    if start is not None:
        params["start_date"] = start
    if end is not None:
        params["end_date"] = end
    return params


def _optional_params(
    params: dict[str, Any], extra: Any, keys: tuple[str, ...]
) -> dict[str, Any]:
    """透传 ``request.params`` 中的可选参数；日期样式的值归一为 ``YYYYMMDD``。"""

    if not isinstance(extra, dict):
        return params
    for key in keys:
        value = extra.get(key)
        if isinstance(value, str) and value.strip():
            text = value.strip()
            compacted = _compact_day(text)
            params[key] = compacted if compacted is not None else text
    return params


def _build_ohlcv_records(
    rows: Any, start_date: Any, end_date: Any
) -> list[dict[str, Any]]:
    """把 Tushare 日线行解包为统一记录：日期升序、量额换算为标准单位。

    - ``vol``（手）×100 → 股；``amount``（千元）×1000 → 元；
    - 缺乏有效正数 open/high/low/close 的行整行跳过；
    - 同一日期重复时后出现的行覆盖先出现的行；
    - 按 ``[start_date, end_date]``（``YYYY-MM-DD``）过滤，None 表示该侧不限制。
    """

    start = parse_day(start_date) if start_date is not None else None
    end = parse_day(end_date) if end_date is not None else None
    merged: dict[str, dict[str, Any]] = {}
    for row in rows or ():
        if not isinstance(row, dict):
            continue
        day = parse_day(row.get("trade_date"))
        if day is None:
            continue
        if start is not None and day < start:
            continue
        if end is not None and day > end:
            continue
        prices: dict[str, float] = {}
        valid = True
        for key in _PRICE_KEYS:
            value = clean_number(row.get(key))
            if value is None or value <= 0:
                valid = False
                break
            prices[key] = value
        if not valid:
            continue
        record: dict[str, Any] = {"date": day, **prices}
        vol = clean_number(row.get("vol"))
        record["volume"] = round(vol * 100.0, 4) if vol is not None and vol >= 0 else None
        amount = clean_number(row.get("amount"))
        record["amount"] = round(amount * 1000.0, 4) if amount is not None and amount >= 0 else None
        merged[day] = record
    return [merged[key] for key in sorted(merged)]


def _build_factor_map(rows: Any) -> dict[str, float]:
    """复权因子表 → ``{YYYY-MM-DD: factor}``；日期无法识别的行跳过。"""

    factors: dict[str, float] = {}
    for row in rows or ():
        if not isinstance(row, dict):
            continue
        day = parse_day(row.get("trade_date"))
        if day is None:
            continue
        value = clean_number(row.get("adj_factor"))
        if value is not None:
            factors[day] = value
    return factors


def _apply_adjustment(
    records: list[dict[str, Any]], factor_by_day: dict[str, float], adjustment: str
) -> list[dict[str, Any]]:
    """按复权因子改写 OHLC；任一交易日因子缺失或非正即 Fail-Closed。

    records 必须已按日期升序；qfq 以窗口内最新交易日因子为锚。
    """

    for record in records:
        factor = factor_by_day.get(record["date"])
        if factor is None or not factor > 0:
            raise ProviderUnavailableError(
                "复权因子缺失或不完整，拒绝混合未复权价格",
                code="ADJ_FACTOR_MISSING",
                provider_id=_PROVIDER_ID,
            )
    if adjustment == "hfq":
        for record in records:
            factor = factor_by_day[record["date"]]
            for key in _PRICE_KEYS:
                record[key] = round(record[key] * factor, 4)
    else:  # qfq
        latest_factor = factor_by_day[records[-1]["date"]]
        for record in records:
            ratio = factor_by_day[record["date"]] / latest_factor
            for key in _PRICE_KEYS:
                record[key] = round(record[key] * ratio, 4)
    # 四舍五入后修正极值边界，保持 high >= max(open, close) >= min(open, close) >= low。
    for record in records:
        record["high"] = max(record["high"], record["open"], record["close"])
        record["low"] = min(record["low"], record["open"], record["close"])
    return records


class TushareProProvider:
    """Tushare Pro BYOK：A 股/ETF 日线、指数日线、财务摘要、公告与交易日历。"""

    def __init__(
        self,
        *,
        transport: Callable[[str, dict[str, Any], float], dict[str, Any]] | None = None,
        timeout: float = 15.0,
        max_response_bytes: int = 5_000_000,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.meta = builtin_meta(_PROVIDER_ID)
        self._transport = transport if transport is not None else self._default_transport
        self._timeout = timeout
        self._max_response_bytes = max_response_bytes
        self._clock = clock

    # ── 端点校验与标准库传输 ────────────────────────────────────────

    def _validate_endpoint(self, endpoint: str) -> str:
        """校验网关地址：仅 http/https、无换行、无内嵌凭据；违者结构化报错。"""

        if not isinstance(endpoint, str):
            raise ProviderUnavailableError(
                "Tushare Pro endpoint 必须是字符串",
                code="TUSHARE_INVALID_ENDPOINT",
                provider_id=_PROVIDER_ID,
                retryable=False,
            )
        if "\r" in endpoint or "\n" in endpoint:
            raise ProviderUnavailableError(
                "Tushare Pro endpoint 不允许换行符",
                code="TUSHARE_INVALID_ENDPOINT",
                provider_id=_PROVIDER_ID,
                retryable=False,
            )
        try:
            parsed = urllib.parse.urlparse(endpoint)
        except ValueError:
            parsed = None
        if (
            parsed is None
            or parsed.scheme not in ("http", "https")
            or not parsed.netloc
            or not parsed.hostname
        ):
            raise ProviderUnavailableError(
                "Tushare Pro endpoint 必须是有效的 http/https 地址",
                code="TUSHARE_INVALID_ENDPOINT",
                provider_id=_PROVIDER_ID,
                retryable=False,
            )
        if parsed.username or parsed.password:
            raise ProviderUnavailableError(
                "Tushare Pro endpoint 不允许内嵌用户名或密码",
                code="TUSHARE_INVALID_ENDPOINT",
                provider_id=_PROVIDER_ID,
                retryable=False,
            )
        return endpoint

    def _default_transport(
        self, endpoint: str, payload: dict[str, Any], timeout: float
    ) -> dict[str, Any]:
        """标准库 HTTP JSON 传输；token 只进请求体，错误消息一律脱敏。"""

        token = payload.get("token") if isinstance(payload, dict) else None
        secrets = [token] if isinstance(token, str) else []
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            endpoint,
            data=data,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with _open_endpoint(request, timeout=timeout) as response:
                raw = response.read(self._max_response_bytes + 1)
        except ProviderUnavailableError:
            raise
        except Exception as exc:
            raise ProviderUnavailableError(
                f"Tushare Pro 网络传输失败: "
                f"{redact_message(str(exc) or type(exc).__name__, secrets)}",
                code="TUSHARE_TRANSPORT_FAILED",
                provider_id=_PROVIDER_ID,
                retryable=True,
            ) from exc
        if len(raw) > self._max_response_bytes:
            raise ProviderUnavailableError(
                f"Tushare Pro 响应超过大小上限（{self._max_response_bytes} 字节）",
                code="TUSHARE_RESPONSE_TOO_LARGE",
                provider_id=_PROVIDER_ID,
                retryable=False,
            )
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ProviderUnavailableError(
                f"Tushare Pro 响应编码错误: {redact_message(str(exc), secrets)}",
                code="TUSHARE_BAD_RESPONSE",
                provider_id=_PROVIDER_ID,
                retryable=False,
            ) from exc
        try:
            result = json.loads(text)
        except json.JSONDecodeError as exc:
            raise ProviderUnavailableError(
                f"Tushare Pro 响应不是合法 JSON: {redact_message(str(exc), secrets)}",
                code="TUSHARE_BAD_RESPONSE",
                provider_id=_PROVIDER_ID,
                retryable=False,
            ) from exc
        if not isinstance(result, dict):
            raise ProviderUnavailableError(
                "Tushare Pro 响应不是 JSON 对象",
                code="TUSHARE_BAD_RESPONSE",
                provider_id=_PROVIDER_ID,
                retryable=False,
            )
        return result

    # ── API 调用与错误码映射 ────────────────────────────────────────

    def _raise_api_error(self, api_name: str, msg: Any, raw_code: Any, token: str) -> None:
        """把非零响应映射为结构化错误码；消息先脱敏再抛出。"""

        safe_msg = redact_message(str(msg) if msg is not None else "", [token])
        lowered = safe_msg.lower()
        detail = f"Tushare Pro 接口 {api_name} 返回错误（code={raw_code}）: {safe_msg}"
        if (
            raw_code == 40101
            or "token" in lowered
            or "无效" in safe_msg
            or "认证" in safe_msg
            or "invalid token" in lowered
        ):
            raise ProviderUnavailableError(
                detail,
                code="TUSHARE_AUTH_FAILED",
                provider_id=_PROVIDER_ID,
                retryable=False,
            )
        if "权限" in safe_msg or "积分" in safe_msg or "permission" in lowered:
            raise ProviderUnavailableError(
                detail,
                code="TUSHARE_PERMISSION_DENIED",
                provider_id=_PROVIDER_ID,
                retryable=False,
            )
        if (
            raw_code == 40203
            or "每分钟" in safe_msg
            or "频率" in safe_msg
            or "限流" in safe_msg
            or "rate" in lowered
        ):
            raise ProviderUnavailableError(
                detail,
                code="TUSHARE_RATE_LIMITED",
                provider_id=_PROVIDER_ID,
                retryable=True,
            )
        raise ProviderUnavailableError(
            detail, code="TUSHARE_API_ERROR", provider_id=_PROVIDER_ID, retryable=True
        )

    def _call_api(
        self,
        api_name: str,
        params: dict[str, Any],
        config: dict[str, Any] | None,
        *,
        fields: str = "",
        disclosure_meta: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        """发送一次 Tushare Pro API 调用并解包为行记录；错误一律结构化。"""

        config = config if isinstance(config, dict) else {}
        token = str(config.get("token") or "").strip()
        if not token:
            raise ProviderUnavailableError(
                "Tushare Pro 尚未配置 API Token",
                code="TUSHARE_NOT_CONFIGURED",
                provider_id=_PROVIDER_ID,
                retryable=False,
            )
        endpoint = self._validate_endpoint(config.get("endpoint") or _DEFAULT_ENDPOINT)
        payload = {"api_name": api_name, "token": token, "params": params, "fields": fields}
        response = self._transport(endpoint, payload, self._timeout)
        if not isinstance(response, dict):
            raise ProviderUnavailableError(
                "Tushare Pro 响应不是 JSON 对象",
                code="TUSHARE_BAD_RESPONSE",
                provider_id=_PROVIDER_ID,
            )
        raw_code = response.get("code")
        if raw_code != 0:
            self._raise_api_error(api_name, response.get("msg"), raw_code, token)
        data = response.get("data")
        if (data is None or data == {}) and disclosure_meta is None:
            return []
        if not isinstance(data, dict):
            raise ProviderUnavailableError(
                "Tushare Pro 响应 data 结构无效",
                code="TUSHARE_BAD_RESPONSE",
                provider_id=_PROVIDER_ID,
            )
        fields_list = data.get("fields")
        items = data.get("items")
        if not isinstance(fields_list, list) or not all(
            isinstance(item, str) and item for item in fields_list
        ):
            raise ProviderUnavailableError(
                "Tushare Pro 响应 fields 结构无效",
                code="TUSHARE_BAD_RESPONSE",
                provider_id=_PROVIDER_ID,
            )
        if not isinstance(items, list):
            raise ProviderUnavailableError(
                "Tushare Pro 响应 items 结构无效",
                code="TUSHARE_BAD_RESPONSE",
                provider_id=_PROVIDER_ID,
            )
        if disclosure_meta is not None:
            more = data.get("has_more",response.get("has_more"))
            total = data.get("total")
            if ((more is not None and more is not False) or
                    (total is not None and (type(total) is not int or total != len(items)))):
                raise ProviderUnavailableError(
                    "Tushare Pro 公告分页未完成，请缩小日期范围",
                    code="TUSHARE_BAD_RESPONSE",provider_id=_PROVIDER_ID,
                )
            # Missing pagination metadata cannot prove that a non-empty
            # page contains every announcement in a large date range.
            if more is False or total == len(items) or not items:
                disclosure_meta["complete"] = True
        if items and not fields_list:
            raise ProviderUnavailableError(
                "Tushare Pro 响应缺少字段名",
                code="TUSHARE_BAD_RESPONSE",
                provider_id=_PROVIDER_ID,
            )
        rows: list[dict[str, Any]] = []
        for item in items:
            if not isinstance(item, (list, tuple)):
                raise ProviderUnavailableError(
                    "Tushare Pro 响应行结构无效",
                    code="TUSHARE_BAD_RESPONSE",
                    provider_id=_PROVIDER_ID,
                )
            rows.append(dict(zip(fields_list, item)))
        return rows

    # ── 能力分派 ────────────────────────────────────────────────────

    def fetch(self, request: DataRequest, config: dict[str, Any]) -> DataResponse:
        if request.capability == "daily_ohlcv":
            return self._fetch_daily(request, config)
        if request.capability == "index_daily":
            return self._fetch_index_daily(request, config)
        if request.capability == "financial_summary":
            return self._fetch_financial_summary(request, config)
        if request.capability == "announcements":
            return self._fetch_announcements(request, config)
        if request.capability == "trading_calendar":
            return self._fetch_trading_calendar(request, config)
        raise ContractMismatchError(
            f"Tushare Pro 不支持能力 {request.capability}", provider_id=_PROVIDER_ID
        )

    def _require_symbol(self, request: DataRequest, hint: str) -> str:
        symbol = request.symbol.strip() if isinstance(request.symbol, str) else ""
        if not symbol:
            raise ContractMismatchError(
                f"{hint}需要明确的证券代码", provider_id=_PROVIDER_ID
            )
        return symbol

    def _fetch_daily(self, request: DataRequest, config: dict[str, Any]) -> DataResponse:
        if request.asset_class not in ("a_share", "etf"):
            raise ContractMismatchError(
                "Tushare Pro 日线仅支持 A 股与场内 ETF；指数请使用 index_daily",
                provider_id=_PROVIDER_ID,
            )
        if request.adjustment not in ("none", "qfq", "hfq"):
            raise ContractMismatchError(
                f"Tushare Pro 不支持复权口径 {request.adjustment}",
                provider_id=_PROVIDER_ID,
            )
        symbol = self._require_symbol(request, "Tushare Pro 日线")
        ts_code = to_ts_code(symbol, request.asset_class)
        price_api = "daily" if request.asset_class == "a_share" else "fund_daily"
        factor_api = "adj_factor" if request.asset_class == "a_share" else "fund_adj"
        params = _window_params(request, {"ts_code": ts_code})
        rows = self._call_api(price_api, params, config)
        records = _build_ohlcv_records(rows, request.start_date, request.end_date)
        if request.adjustment in ("qfq", "hfq") and records:
            if request.before_request:
                request.before_request()
            factor_rows = self._call_api(factor_api, params, config)
            records = _apply_adjustment(records, _build_factor_map(factor_rows), request.adjustment)
        return DataResponse(
            provider_id=_PROVIDER_ID,
            tier=self.meta.tier,
            capability=request.capability,
            records=records,
            symbol=request.symbol,
            asset_class=request.asset_class,
            adjustment=request.adjustment,
            volume_verified=True,
            volume_unit="shares",
            volume_unit_evidence=f"tushare_pro:{price_api} vol(手)*100 -> shares; amount(千元)*1000 -> CNY",
            source_endpoint=f"tushare_pro:{price_api}",
            observed_at=datetime.now(timezone.utc).isoformat(),
            raw_meta={
                "api_name": price_api,
                "ts_code": ts_code,
                "adjustment": request.adjustment,
                "bars": len(records),
            },
        )

    def _fetch_index_daily(self, request: DataRequest, config: dict[str, Any]) -> DataResponse:
        if request.asset_class != "index":
            raise ContractMismatchError(
                "Tushare Pro index_daily 要求资产类别为 index", provider_id=_PROVIDER_ID
            )
        if request.adjustment != "none":
            raise ContractMismatchError(
                "Tushare Pro 指数日线不支持复权", provider_id=_PROVIDER_ID
            )
        symbol = self._require_symbol(request, "Tushare Pro 指数日线")
        ts_code = to_ts_code(symbol, "index")
        params = _window_params(request, {"ts_code": ts_code})
        rows = self._call_api("index_daily", params, config)
        records = _build_ohlcv_records(rows, request.start_date, request.end_date)
        return DataResponse(
            provider_id=_PROVIDER_ID,
            tier=self.meta.tier,
            capability=request.capability,
            records=records,
            symbol=request.symbol,
            asset_class=request.asset_class,
            adjustment=request.adjustment,
            volume_verified=True,
            volume_unit="shares",
            volume_unit_evidence="tushare_pro:index_daily vol(手)*100 -> shares; amount(千元)*1000 -> CNY",
            source_endpoint="tushare_pro:index_daily",
            observed_at=datetime.now(timezone.utc).isoformat(),
            raw_meta={
                "api_name": "index_daily",
                "ts_code": ts_code,
                "adjustment": request.adjustment,
                "bars": len(records),
            },
        )

    def _fetch_financial_summary(self, request: DataRequest, config: dict[str, Any]) -> DataResponse:
        if request.asset_class != "a_share":
            raise ContractMismatchError(
                "Tushare Pro financial_summary 仅支持 A 股", provider_id=_PROVIDER_ID
            )
        symbol = self._require_symbol(request, "Tushare Pro 财务摘要")
        ts_code = to_ts_code(symbol, "a_share")
        params = _window_params(request, {"ts_code": ts_code})
        params = _optional_params(
            params, request.params, ("start_date", "end_date", "period")
        )
        rows = self._call_api("fina_indicator", params, config)
        return DataResponse(
            provider_id=_PROVIDER_ID,
            tier=self.meta.tier,
            capability=request.capability,
            records=rows,
            symbol=request.symbol,
            asset_class=request.asset_class,
            source_endpoint="tushare_pro:fina_indicator",
            observed_at=datetime.now(timezone.utc).isoformat(),
            raw_meta={"api_name": "fina_indicator", "ts_code": ts_code},
        )

    def _fetch_announcements(self, request: DataRequest, config: dict[str, Any]) -> DataResponse:
        if request.asset_class != "a_share":
            raise ContractMismatchError(
                "Tushare Pro announcements 仅支持 A 股", provider_id=_PROVIDER_ID
            )
        symbol = self._require_symbol(request, "Tushare Pro 公告")
        ts_code = to_ts_code(symbol, "a_share")
        from ..disclosures import requested_window
        start, end = requested_window(request)
        params = {"ts_code":ts_code, "start_date":start, "end_date":end}
        meta = {"api_name":"anns_d", "ts_code":ts_code}
        rows = self._call_api("anns_d", params, config, disclosure_meta=meta)
        for row in rows:
            if isinstance(row, dict) and row.get("ann_date") is not None:
                normalized = parse_day(row["ann_date"])
                if normalized is not None:
                    row["ann_date"] = normalized
        return DataResponse(
            provider_id=_PROVIDER_ID,
            tier=self.meta.tier,
            capability=request.capability,
            records=rows,
            symbol=request.symbol,
            asset_class=request.asset_class,
            source_endpoint="tushare_pro:anns_d",
            observed_at=datetime.now(timezone.utc).isoformat(),
            raw_meta=meta,
        )

    def _fetch_trading_calendar(self, request: DataRequest, config: dict[str, Any]) -> DataResponse:
        params = _window_params(request, {"exchange": "SSE", "is_open": "1"})
        rows = self._call_api("trade_cal", params, config)
        records: list[dict[str, Any]] = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            if row.get("is_open") not in (1, "1", True):
                continue
            day = parse_day(row.get("cal_date"))
            if day is None:
                continue
            records.append({"trade_date": day, "exchange": row.get("exchange") or "SSE"})
        records.sort(key=lambda item: item["trade_date"])
        return DataResponse(
            provider_id=_PROVIDER_ID,
            tier=self.meta.tier,
            capability=request.capability,
            records=records,
            symbol=request.symbol,
            asset_class=request.asset_class,
            source_endpoint="tushare_pro:trade_cal",
            observed_at=datetime.now(timezone.utc).isoformat(),
            raw_meta={"api_name": "trade_cal", "exchange": "SSE"},
        )

    # ── 连接测试探针 ────────────────────────────────────────────────

    def check_health(self, config: dict[str, Any]) -> dict[str, Any]:
        """连接探针：未配置零网络；已配置用轻量只读 trade_cal 请求验证凭据。"""

        config = config if isinstance(config, dict) else {}
        token = str(config.get("token") or "").strip()
        if not token:
            return {
                "status": "unconfigured",
                "provider_id": _PROVIDER_ID,
                "error_code": "TUSHARE_NOT_CONFIGURED",
                "message": "尚未配置 API Token",
            }
        started = self._clock()
        try:
            self._call_api(
                "trade_cal",
                {"exchange": "SSE", "start_date": "20250102", "end_date": "20250102", "is_open": "1"},
                config,
            )
        except Exception as exc:
            return {
                "status": "unhealthy",
                "provider_id": _PROVIDER_ID,
                "error_code": getattr(exc, "code", "TUSHARE_HEALTH_FAILED"),
                "message": redact_message(str(exc) or type(exc).__name__, [token]),
            }
        return {
            "status": "healthy",
            "provider_id": _PROVIDER_ID,
            "latency_ms": round(max(0.0, (self._clock() - started) * 1000), 2),
            "message": "Tushare Pro 连接与凭据验证通过",
        }
