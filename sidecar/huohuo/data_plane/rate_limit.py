# -*- coding: utf-8 -*-
"""限流与熔断：按 domain / provider_id 隔离，时钟与休眠可注入以便确定性单测。"""

from __future__ import annotations

import threading
import time
from typing import Any, Callable


class TokenBucketLimiter:
    """线程安全令牌桶；每个 domain 独立桶，按时间补充令牌。"""

    def __init__(
        self,
        *,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._clock = clock
        self._sleep = sleep
        self._lock = threading.Lock()
        self._limits: dict[str, tuple[float, int]] = {}
        # domain -> [tokens, updated_at]
        self._buckets: dict[str, list[float]] = {}

    def configure(self, domain: str, rate_per_sec: float, burst: int) -> None:
        if rate_per_sec <= 0 or burst <= 0:
            raise ValueError("限流配置必须为正数")
        with self._lock:
            self._limits[domain] = (float(rate_per_sec), int(burst))
            if domain not in self._buckets:
                self._buckets[domain] = [float(burst), self._clock()]

    def is_configured(self, domain: str) -> bool:
        with self._lock:
            return domain in self._limits

    def _refill(self, domain: str) -> list[float] | None:
        limits = self._limits.get(domain)
        if limits is None:
            return None
        rate, burst = limits
        bucket = self._buckets.get(domain)
        if bucket is None:
            bucket = self._buckets[domain] = [float(burst), self._clock()]
        now = self._clock()
        elapsed = max(0.0, now - bucket[1])
        bucket[0] = min(float(burst), bucket[0] + elapsed * rate)
        bucket[1] = now
        return bucket

    def try_acquire(self, domain: str, tokens: float = 1.0) -> bool:
        """尝试取令牌；未配置限流的 domain 不限制。"""

        if tokens <= 0:
            return True
        with self._lock:
            bucket = self._refill(domain)
            if bucket is None:
                return True
            if bucket[0] >= tokens:
                bucket[0] -= tokens
                return True
            return False

    def _wait_seconds(self, domain: str, tokens: float) -> float:
        limits = self._limits.get(domain)
        if limits is None:
            return 0.0
        rate, _burst = limits
        bucket = self._refill(domain)
        if bucket is None:  # pragma: no cover - 与 _wait_seconds 调用时序一致
            return 0.0
        missing = tokens - bucket[0]
        if missing <= 0:
            return 0.0
        return missing / rate

    def acquire(self, domain: str, tokens: float = 1.0, timeout: float | None = None) -> bool:
        """阻塞式获取；timeout 为 None 时一直等待，超时返回 False。"""

        deadline = None if timeout is None else self._clock() + timeout
        while True:
            if self.try_acquire(domain, tokens):
                return True
            wait = self._wait_seconds(domain, tokens)
            if wait <= 0:
                #  refill 后令牌已够：立即重试，不睡眠。
                continue
            if deadline is not None:
                remaining = deadline - self._clock()
                if remaining <= 0 or wait > remaining:
                    return False
                self._sleep(min(wait, remaining))
            else:
                self._sleep(wait)

    def remaining(self, domain: str) -> float:
        with self._lock:
            bucket = self._refill(domain)
            if bucket is None:
                return 0.0
            return bucket[0]


class CircuitBreaker:
    """线程安全熔断器：连续失败达阈值即熔断，冷却后允许单次探测。"""

    def __init__(
        self,
        *,
        clock: Callable[[], float] = time.monotonic,
        failure_threshold: int = 3,
        cooldown_seconds: float = 60.0,
    ) -> None:
        if failure_threshold <= 0:
            raise ValueError("失败阈值必须为正数")
        if cooldown_seconds <= 0:
            raise ValueError("冷却时间必须为正数")
        self._clock = clock
        self._failure_threshold = int(failure_threshold)
        self._cooldown_seconds = float(cooldown_seconds)
        self._lock = threading.Lock()
        self._states: dict[str, dict[str, Any]] = {}

    def _state(self, provider_id: str) -> dict[str, Any]:
        state = self._states.get(provider_id)
        if state is None:
            state = self._states[provider_id] = {
                "status": "closed",
                "consecutive_failures": 0,
                "circuit_open_until": 0.0,
                "last_error_code": "",
                "last_error_message": "",
            }
        return state

    def allow_request(self, provider_id: str) -> bool:
        with self._lock:
            state = self._state(provider_id)
            if state["status"] == "closed":
                return True
            if state["status"] == "half_open":
                return False
            if self._clock() >= state["circuit_open_until"]:
                state["status"] = "half_open"
                return True
            return False

    def record_success(self, provider_id: str) -> dict[str, Any]:
        with self._lock:
            state = self._state(provider_id)
            state["status"] = "closed"
            state["consecutive_failures"] = 0
            state["circuit_open_until"] = 0.0
            state["last_error_code"] = ""
            state["last_error_message"] = ""
            return dict(state)

    def record_failure(
        self,
        provider_id: str,
        error_code: str = "",
        message: str = "",
    ) -> dict[str, Any]:
        with self._lock:
            state = self._state(provider_id)
            state["consecutive_failures"] += 1
            state["last_error_code"] = error_code
            state["last_error_message"] = message
            if state["status"] == "half_open" or state["consecutive_failures"] >= self._failure_threshold:
                state["status"] = "open"
                state["circuit_open_until"] = self._clock() + self._cooldown_seconds
            return dict(state)

    def state(self, provider_id: str) -> dict[str, Any]:
        with self._lock:
            return dict(self._state(provider_id))