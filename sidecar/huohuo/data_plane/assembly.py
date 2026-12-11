# -*- coding: utf-8 -*-
"""一站式数据平面装配：内置 Provider、日线缓存、注册表与网关。

``create_data_plane`` 是 sidecar 内部唯一的装配入口；测试可通过注入假依赖
（caller / fetcher / reader）保持零网络。
"""

from __future__ import annotations

import time
from typing import Any, Callable, Iterable

from .bar_cache import DailyBarCache
from .contracts import DataProvider
from .gateway import DataGateway
from .providers import (
    AkShareProvider,
    BaoStockProvider,
    CninfoProvider,
    SinaTencentProvider,
    TushareProProvider,
)
from .registry import DataProviderRegistry


def build_builtin_providers(
    *,
    cninfo_caller: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    baostock_fetcher: Callable[..., Any] | None = None,
    sina_quote_reader: Callable[..., Any] | None = None,
    sina_kline_reader: Callable[..., Any] | None = None,
    sina_calendar_factory: Callable[[], Any] | None = None,
    akshare_caller: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    tushare_transport: Callable[..., Any] | None = None,
) -> list[DataProvider]:
    """构造 Phase 1 的五个内置适配器；参数用于零网络单测注入假依赖。"""

    return [
        CninfoProvider(caller=cninfo_caller),
        BaoStockProvider(fetcher=baostock_fetcher),
        SinaTencentProvider(
            quote_reader=sina_quote_reader,
            kline_reader=sina_kline_reader,
            calendar_factory=sina_calendar_factory,
        ),
        AkShareProvider(caller=akshare_caller),
        TushareProProvider(transport=tushare_transport),
    ]


def create_data_plane(
    store: Any,
    *,
    clock: Callable[[], float] = time.monotonic,
    providers: Iterable[DataProvider] | None = None,
    with_bar_cache: bool = True,
) -> tuple[DataProviderRegistry, DataGateway, DailyBarCache | None]:
    """返回 ``(registry, gateway, bar_cache)``。

    ``with_bar_cache=False`` 时网关不带缓存（与 B1 行为一致）；
    ``providers`` 显式传入时按传入列表注册（空列表表示不注册任何 Provider）。
    """

    bar_cache = DailyBarCache(store) if with_bar_cache else None
    registry = DataProviderRegistry(
        store,
        providers=providers if providers is not None else build_builtin_providers(),
        clock=time.time,
    )
    gateway = DataGateway(registry, clock=clock, bar_cache=bar_cache)
    return registry, gateway, bar_cache