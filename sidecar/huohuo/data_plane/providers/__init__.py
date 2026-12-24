# -*- coding: utf-8 -*-
"""Phase 1 内置标准适配器：巨潮资讯（L0）、BaoStock（L1）、新浪/腾讯（L1）、
AKShare（L1）、Tushare Pro（L2 BYOK）。

全部适配器只依赖注入的只读通道（隔离子进程、既有 market 模块或注入的 HTTP
传输）；零网络单测通过构造注入假依赖完成。Tushare Pro 的网关地址仅来自经
校验的数据源配置，绝不接受调用方任意 URL 或可执行代码。
"""

from .akshare import AkShareProvider
from .baostock import BaoStockProvider
from .cninfo import CninfoProvider
from .sina_tencent import SinaTencentProvider
from .tushare_pro import TushareProProvider

__all__ = [
    "AkShareProvider",
    "BaoStockProvider",
    "CninfoProvider",
    "SinaTencentProvider",
    "TushareProProvider",
]
from .http_custom import HttpCustomProvider
__all__.append("HttpCustomProvider")
