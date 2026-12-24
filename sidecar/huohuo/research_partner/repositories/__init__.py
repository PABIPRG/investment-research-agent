"""同一业务事务里的领域仓储。只暴露具名操作、只读记录与写入结果。"""
from __future__ import annotations

from typing import Protocol

from .investment import (InvestmentRepository, RiskRepository, WatchesRepository, PersonalizationRepository)
from .mandates import (MandatesRepository, JobsRepository, HistoryRepository)
from .notifications import (
    NotificationsRepository, AdaptiveRepository, AttentionRepository, ChannelTestsRepository,
    WebpushRepository,
)
from .research import (
    EntitiesRepository, EvidenceRepository, ToolsRepository, IndustryRepository, ExecutionsRepository,
)
from .sources import (
    SourcesRepository, AgreementsRepository, DiscoveryRepository, RecoveryRepository, BarsRepository,
    MarketRepository,
)
from .strategies import (
    StrategiesRepository, SignalsRepository, SuggestionsRepository, PluginsRepository, LegacyRepository,
)
from .transfer import TransferRepository


class Repositories(Protocol):
    @property
    def in_write_transaction(self) -> bool: ...

    @property
    def sources(self) -> SourcesRepository: ...

    @property
    def agreements(self) -> AgreementsRepository: ...

    @property
    def discovery(self) -> DiscoveryRepository: ...

    @property
    def recovery(self) -> RecoveryRepository: ...

    @property
    def bars(self) -> BarsRepository: ...

    @property
    def market(self) -> MarketRepository: ...

    @property
    def entities(self) -> EntitiesRepository: ...

    @property
    def evidence(self) -> EvidenceRepository: ...

    @property
    def tools(self) -> ToolsRepository: ...

    @property
    def industry(self) -> IndustryRepository: ...

    @property
    def executions(self) -> ExecutionsRepository: ...

    @property
    def investment(self) -> InvestmentRepository: ...

    @property
    def risk(self) -> RiskRepository: ...

    @property
    def watches(self) -> WatchesRepository: ...

    @property
    def personalization(self) -> PersonalizationRepository: ...

    @property
    def mandates(self) -> MandatesRepository: ...

    @property
    def jobs(self) -> JobsRepository: ...

    @property
    def history(self) -> HistoryRepository: ...

    @property
    def strategies(self) -> StrategiesRepository: ...

    @property
    def signals(self) -> SignalsRepository: ...

    @property
    def suggestions(self) -> SuggestionsRepository: ...

    @property
    def plugins(self) -> PluginsRepository: ...

    @property
    def legacy(self) -> LegacyRepository: ...

    @property
    def notifications(self) -> NotificationsRepository: ...

    @property
    def adaptive(self) -> AdaptiveRepository: ...

    @property
    def attention(self) -> AttentionRepository: ...

    @property
    def channel_tests(self) -> ChannelTestsRepository: ...

    @property
    def webpush(self) -> WebpushRepository: ...

    @property
    def transfer(self) -> TransferRepository: ...
