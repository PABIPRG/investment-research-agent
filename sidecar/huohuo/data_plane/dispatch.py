"""Bounded per-execution singleflight. Only routing facts survive closing the context."""
from __future__ import annotations

import math
import threading
import uuid
from concurrent.futures import Future, TimeoutError
from contextlib import contextmanager
from contextvars import ContextVar
from copy import deepcopy
from dataclasses import fields, replace

from ..execution import digest
from .contracts import ProviderUnavailableError
from .routing import plan, validate
from .windows import prepare


class Execution:
    def __init__(self, gateway, budget, *, cancelled=None, queue=True):
        if type(budget) not in (int,float) or not math.isfinite(budget) or budget <= 0:
            raise ValueError("执行预算必须是正数")
        self.gateway = gateway
        self.execution_id = uuid.uuid4().hex
        self.deadline = gateway.clock() + budget
        self.queue = queue
        self.cancelled = cancelled
        self._closed = threading.Event()
        self._lock = threading.Lock()
        self._calls = {}
        self._budget = gateway.max_requests
        self.sources = []
        self.failures = []
        self.actions = self.connection_ids = self.allowed_upstreams = ()
        self.approved = None
        self.owner = None
        self._step = ContextVar("source_step", default=None)

    @property
    def remaining(self):
        step = self._step.get()
        return max(0., (step[0] if step else self.deadline) - self.gateway.clock())

    @contextmanager
    def step(self, *, reserve=0):
        """Trace actual reads, including singleflight hits, without creating a second budget."""
        parent = self._step.get()
        deadline = (parent[0] if parent else self.deadline) - max(0, reserve)
        reads = []
        token = self._step.set((deadline, reads))
        try:
            self.check()
            yield reads
        finally:
            self._step.reset(token)

    def cancel(self):
        self._closed.set()
        with self._lock:
            self._calls.clear()

    def reserve(self):
        with self._lock:
            if self._budget <= 0:
                raise ProviderUnavailableError("本次请求额度已用完",code="BUDGET_EXHAUSTED")
            self._budget -= 1

    def check(self):
        if self._closed.is_set() or (self.cancelled and self.cancelled() is not False):
            raise ProviderUnavailableError("本次执行已取消", code="CANCELLED", retryable=False)
        if not self.remaining:
            raise ProviderUnavailableError("本次执行时间已用完", code="BUDGET_EXHAUSTED")
        if self.approved:
            self.approved.check()

    def fetch(self, request):
        self.check()
        request = replace(deepcopy(request),
                          actions=tuple(dict.fromkeys((*request.actions, *self.actions))),
                          connection_ids=self.connection_ids or request.connection_ids,
                          allowed_upstreams=self.allowed_upstreams or request.allowed_upstreams)
        request = prepare(request, self.gateway._completed_cutoff())
        key = digest({f.name: getattr(request, f.name) for f in fields(request) if f.compare})
        with self._lock:
            future = self._calls.get(key)
            first = future is None
            if first:
                future = self._calls[key] = Future()
        if first:
            try:
                if self.approved:
                    request, routes = self.approved.resolve(request)
                    blocked = {}
                else:
                    routes, blocked = plan(self.gateway.registry, request)
                response, route = self.gateway._dispatch(self, request, routes, blocked)
                self.check()
                with self._lock:
                    self.sources.append(deepcopy(response.provenance))
                future.set_result((response, route))
            except BaseException as exc:
                if isinstance(exc,ProviderUnavailableError):
                    self.failures.append(exc.code)
                    if exc.quality or exc.code in ("RATE_LIMITED","BUDGET_EXHAUSTED"):
                        # A pending item has no data. A later pass may retry it within this run.
                        with self._lock:
                            self._calls.pop(key, None)
                future.set_exception(exc)
        try:
            response, route = future.result(timeout=self.remaining)
        except TimeoutError:
            raise ProviderUnavailableError("等待行情超时", code="BUDGET_EXHAUSTED") from None
        self.check()
        validate(self.gateway.registry, request, route)
        step = self._step.get()
        if step is not None:
            step[1].append(response.provenance)
        return deepcopy(response)

    def fetch_many(self, requests):
        results = []
        for req in requests:
            item = {"symbol": req.symbol, "capability": req.capability}
            try:
                response = self.fetch(req)
                results.append({**item, "status": "ok", "response": response})
            except ProviderUnavailableError as exc:
                pending = exc.code in ("BUDGET_EXHAUSTED","RATE_LIMITED","CANCELLED")
                results.append({**item, "status": "pending" if pending else "gap", "reason": exc.code,
                                **({"quality":exc.quality} if exc.quality else {})})
        return results
