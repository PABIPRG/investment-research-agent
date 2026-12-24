"""Trusted request scope supplied by the chat bridge, never by tool arguments."""
from contextlib import contextmanager
from contextvars import ContextVar
from itertools import combinations

from ..contracts import Invalid

_current = ContextVar("research_market_scope", default="primary")
_catalog_only = ContextVar("directory_catalog_only", default=False)
_VENUES = ("SSE", "SZSE", "BSE", "HKEX")
# Canonical order is shared with the chat bridge. A malformed scope never
# degenerates to an unrestricted query at the HTTP boundary.
_MARKETS = {"+".join(group): group for n in range(1, len(_VENUES))
            for group in combinations(_VENUES, n)}
_MARKETS.update(CN=_VENUES[:3], restricted=())


def valid_scope(value):
    return value in ("primary", "issuer") or isinstance(value, str) and value in _MARKETS


@contextmanager
def research_scope(scope, *, catalog_only=False):
    if not valid_scope(scope):
        raise Invalid("本轮研究市场范围无效")
    token = _current.set(scope)
    mode = _catalog_only.set(catalog_only or _catalog_only.get())
    try:
        yield
    finally:
        _catalog_only.reset(mode)
        _current.reset(token)


def turn_scope():
    return _current.get()


def suggestions_allowed():
    return not _catalog_only.get()


def eligible(exchange):
    choice = turn_scope()
    return choice in ("primary", "issuer") or exchange in _MARKETS[choice]
