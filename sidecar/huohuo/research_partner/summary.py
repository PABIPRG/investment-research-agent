"""一页委托的只读输入。只保存本次快照的数据，不缓存权限或最终展示。"""
from __future__ import annotations

from dataclasses import dataclass, field

from .models import (ContactDecision, Mandate, MandateRequirement, MandateRevision,
                     MandateSchedule, MandateSubject, TrackingDependency)
from .repositories.records import Record


@dataclass(slots=True)
class MandatePlan:
    mandate: Mandate
    revision: MandateRevision | None = None
    subjects: list[MandateSubject] = field(default_factory=list)
    requirements: list[MandateRequirement] = field(default_factory=list)
    dependencies: list[TrackingDependency] = field(default_factory=list)
    schedules: list[MandateSchedule] = field(default_factory=list)

    def view(self) -> dict:
        return {
            "mandate": self.mandate.model_dump(mode="json"),
            "revision": self.revision.model_dump(mode="json") if self.revision else None,
            "subjects": [item.model_dump(mode="json") for item in self.subjects],
            "requirements": [item.model_dump(mode="json") for item in self.requirements],
            "dependencies": [item.model_dump(mode="json") for item in self.dependencies],
            "schedules": [item.model_dump(mode="json") for item in self.schedules],
        }


@dataclass(slots=True)
class MandateSummary(MandatePlan):
    generation: int | None = None
    collection: Record | None = None
    position: Record | None = None
    baseline: Record | None = None
    agreement: Record | None = None
    latest: dict | None = None
    failure: Record | None = None
    decision: ContactDecision | None = None
    stale: bool | None = None
    job_decisions: list[ContactDecision] = field(default_factory=list)
    counts: dict[str, int] = field(default_factory=lambda: dict(research=0, notifications=0, evidence=0))
    states: set[str] = field(default_factory=set)
