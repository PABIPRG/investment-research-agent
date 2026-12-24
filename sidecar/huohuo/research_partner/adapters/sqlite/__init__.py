"""同一实例按需创建领域仓储。每次操作均回到当前线程的业务连接。"""
from __future__ import annotations

from collections.abc import Callable
from functools import cached_property
import sqlite3

from .adaptive import Adaptive
from .agreements import Agreements
from .attention import Attention
from .bars import Bars
from .channel_tests import ChannelTests
from .discovery import Discovery
from .entities import Entities
from .evidence import Evidence
from .executions import Executions
from .history import History
from .industry import Industry
from .investment import Investment
from .jobs import Jobs
from .legacy import Legacy
from .mandates import Mandates
from .market import Market
from .notifications import Notifications
from .personalization import Personalization
from .plugins import Plugins
from .recovery import Recovery
from .risk import Risk
from .signals import Signals
from .sources import Sources
from .strategies import Strategies
from .suggestions import Suggestions
from .tools import Tools
from .transfer import Transfer
from .watches import Watches
from .webpush import Webpush


class SQLiteRepositories:
    def __init__(self, connect: Callable[[], sqlite3.Connection], writing: Callable[[], bool]) -> None:
        self._connect = connect
        self._writing = writing

    @property
    def in_write_transaction(self) -> bool:
        return self._writing()

    @cached_property
    def sources(self) -> Sources:
        return Sources(self._connect)

    @cached_property
    def agreements(self) -> Agreements:
        return Agreements(self._connect)

    @cached_property
    def discovery(self) -> Discovery:
        return Discovery(self._connect)

    @cached_property
    def recovery(self) -> Recovery:
        return Recovery(self._connect)

    @cached_property
    def bars(self) -> Bars:
        return Bars(self._connect)

    @cached_property
    def market(self) -> Market:
        return Market(self._connect)

    @cached_property
    def entities(self) -> Entities:
        return Entities(self._connect)

    @cached_property
    def evidence(self) -> Evidence:
        return Evidence(self._connect)

    @cached_property
    def tools(self) -> Tools:
        return Tools(self._connect)

    @cached_property
    def industry(self) -> Industry:
        return Industry(self._connect)

    @cached_property
    def executions(self) -> Executions:
        return Executions(self._connect)

    @cached_property
    def investment(self) -> Investment:
        return Investment(self._connect)

    @cached_property
    def risk(self) -> Risk:
        return Risk(self._connect)

    @cached_property
    def watches(self) -> Watches:
        return Watches(self._connect)

    @cached_property
    def personalization(self) -> Personalization:
        return Personalization(self._connect)

    @cached_property
    def mandates(self) -> Mandates:
        return Mandates(self._connect)

    @cached_property
    def jobs(self) -> Jobs:
        return Jobs(self._connect)

    @cached_property
    def history(self) -> History:
        return History(self._connect)

    @cached_property
    def strategies(self) -> Strategies:
        return Strategies(self._connect)

    @cached_property
    def signals(self) -> Signals:
        return Signals(self._connect)

    @cached_property
    def suggestions(self) -> Suggestions:
        return Suggestions(self._connect)

    @cached_property
    def plugins(self) -> Plugins:
        return Plugins(self._connect)

    @cached_property
    def legacy(self) -> Legacy:
        return Legacy(self._connect)

    @cached_property
    def notifications(self) -> Notifications:
        return Notifications(self._connect)

    @cached_property
    def adaptive(self) -> Adaptive:
        return Adaptive(self._connect)

    @cached_property
    def attention(self) -> Attention:
        return Attention(self._connect)

    @cached_property
    def channel_tests(self) -> ChannelTests:
        return ChannelTests(self._connect)

    @cached_property
    def webpush(self) -> Webpush:
        return Webpush(self._connect)

    @cached_property
    def transfer(self) -> Transfer:
        return Transfer(self._connect)
