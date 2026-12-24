# -*- coding: utf-8 -*-
"""联系决定：按 V1.3 §5.6 的两段判断产出 send / suppress / defer / aggregate。

处理顺序：

1. 读取当前委托版本与联系约定（配置错误单独记为 error）；
2. 资格：委托仍存在、处于 tracking、任务版本仍有效、结果不是迟到结果；
3. 结果完整性：研究未成功完成时不发出联系；
4. 条件评估：met / unmet / unknown / error（定时交付、到期提醒按约定跳过）；
5. 抑制与合并：暂缓、冷却、合并窗口、静默时段；
6. 落 contact_decision；只有新建的 send 决定才交给通知模块投递。

投递失败只记录投递结果，不反向改判；发送前重验资格由调用方在投递前完成。
"""

from __future__ import annotations

import math
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Callable, Mapping, Protocol, runtime_checkable

from ..index_quotes import is_index
from .conditions import ConditionOutcome, evaluate_condition
from .contact_policy import (
    ContactPolicy,
    ContactPolicyError,
    parse_contact_policy,
    parse_quiet_hours,
    quiet_hours_until,
)
from .errors import Conflict
from .models import (
    ConditionState,
    ContactDecision,
    ContactRecord,
    Mandate,
    NotificationPreferences,
    ResearchJob,
    ResearchJobResult,
)
from .ports import BusinessStore

DEFAULT_TIMEZONE = "Asia/Shanghai"

_MERGE_RESULT_WEIGHTS = {"met": 1.0, "unmet": 0.5, "unknown": 0.4, "error": 0.3}


def merge_anchor_score(decision: ContactDecision, at: datetime) -> float:
    """合并窗口展示锚点分：只决定合并后先展示哪条，不影响是否合并。"""

    kind = 1.0 if decision.decision == "send" else 0.6
    result = _MERGE_RESULT_WEIGHTS.get(decision.condition_result, 0.5)
    age = max(0.0, (at - decision.created_at).total_seconds())
    freshness = math.exp(-age / (6 * 3600))
    return 0.5 * kind + 0.3 * result + 0.2 * freshness


def select_merge_anchor(
    decisions: list[ContactDecision], at: datetime
) -> ContactDecision | None:
    """从窗口内决定中选展示锚点；同分时取较新的决定。"""

    if not decisions:
        return None
    return max(decisions, key=lambda item: (merge_anchor_score(item, at), item.created_at))


@runtime_checkable
class ContactDispatcher(Protocol):
    """通知模块的最小投递接口；渠道、静默与重试属于实现方。"""

    def dispatch(self, decision: ContactDecision) -> ContactRecord: ...


@dataclass(frozen=True)
class _Outcome:
    decision: str
    reason_code: str
    condition_result: str
    detail: str = ""
    condition_key: str = ""
    eligible_at: datetime | None = None
    expires_at: datetime | None = None
    adaptive: dict | None = None


class ContactDecisionService:
    def __init__(
        self,
        store: BusinessStore,
        *,
        dispatcher: ContactDispatcher | None = None,
        now: Callable[[], datetime] | None = None,
    ) -> None:
        self.store = store
        self.dispatcher = dispatcher
        self._now = now or (lambda: datetime.now(timezone.utc))

    def evaluate(self, job: ResearchJob, result: ResearchJobResult) -> ContactDecision:
        at = self._now()
        outcome, evidence, policy = self._decide(job, result, at)
        adaptive = outcome.adaptive or {}
        decision = ContactDecision(
            decision_id=_new_decision_id(),
            mandate_id=job.mandate_id,
            mandate_revision=job.mandate_revision,
            job_id=job.job_id,
            decision=outcome.decision,
            reason_code=outcome.reason_code,
            condition_result=outcome.condition_result,
            detail=outcome.detail,
            evidence_ref=evidence or result.evidence_batch_id,
            dedupe_key=f"job:{job.job_id}",
            condition_key=outcome.condition_key,
            eligible_at=outcome.eligible_at,
            expires_at=outcome.expires_at,
            created_at=at,
            adaptive_action=str(adaptive.get("action", "")),
            adaptive_score=adaptive.get("score"),
            adaptive_threshold=adaptive.get("threshold"),
            adaptive_version=(
                f"{adaptive.get('version')}:{adaptive.get('mode')}"
                if adaptive.get("version")
                else ""
            ),
            adaptive_detail=adaptive,
        )
        stored = self.store.save_contact_decision(decision)
        if stored.decision_id == decision.decision_id:
            if (
                policy is not None
                and stored.decision == "defer"
                and stored.reason_code == "condition_unknown"
            ):
                self._schedule_retry(job, stored, policy, at)
            self._dispatch(stored)
        return stored

    def _schedule_retry(
        self,
        job: ResearchJob,
        decision: ContactDecision,
        policy: ContactPolicy,
        at: datetime,
    ) -> None:
        """未知结论进入有限重试；超过约定次数就停在“等待资料/受阻”。"""

        retry_index = int((job.budget or {}).get("retry_index", 0) or 0) + 1
        # 未显式批准成本/时限预算时不产生自动研究费用。
        budget = job.budget or {}
        deadline = budget.get("review_deadline")
        remaining = budget.get("remaining_review_units", 0)
        if not deadline or at.timestamp() >= deadline or remaining <= 0 or retry_index > policy.max_retries:
            return
        retry_job = ResearchJob(
            job_id=f"JOB_{secrets.token_hex(16)}",
            mandate_id=job.mandate_id,
            mandate_revision=job.mandate_revision,
            trigger_event_id=job.trigger_event_id,
            action="condition_retry",
            status="pending",
            attempt_count=0,
            budget={**(job.budget or {}), "retry_of": job.job_id, "retry_index": retry_index, "remaining_review_units": remaining - 1},
            next_run_at=decision.eligible_at or at,
            dedupe_key=f"retry:{job.job_id}:{decision.decision_id}",
            created_at=at,
            updated_at=at,
        )
        try:
            self.store.create_job(retry_job)
        except Conflict:
            # 同一决定只登记一次重试。
            return

    # ── 判定流程 ────────────────────────────────────────────────────

    def _decide(
        self, job: ResearchJob, result: ResearchJobResult, at: datetime
    ) -> tuple[_Outcome, str, ContactPolicy | None]:
        mandate = self.store.get_mandate_internal(job.mandate_id)
        if mandate is None:
            return (
                _Outcome("suppress", "mandate_missing", "unknown", "委托已不存在"),
                "",
                None,
            )

        preferences = self.store.get_notification_preferences(
            mandate.principal_id, mandate.instance_id
        )
        revision = self.store.get_revision(mandate.mandate_id, mandate.current_revision)
        if revision is None:
            return (
                _Outcome("suppress", "revision_missing", "error", "当前委托版本缺失"),
                "",
                None,
            )
        position=getattr(self.store,'position_risk',None)
        position_reason=position.reason(mandate.mandate_id) if position else None
        if position_reason:
            return (_Outcome('suppress',position_reason,'unknown','持仓风险计划当前无联系资格，须核对配置或明确重新布防'),'',None)
        try:
            policy = parse_contact_policy(
                revision.contact_policy,
                default_channels=preferences.channels if preferences else None,
            )
        except ContactPolicyError as exc:
            return (
                _Outcome(
                    "suppress",
                    "contact_policy_invalid",
                    "error",
                    f"联系约定无效：{exc}",
                ),
                "",
                None,
            )

        # ── 资格 ────────────────────────────────────────────────────
        if mandate.status != "tracking":
            return (
                _Outcome(
                    "suppress",
                    "mandate_not_tracking",
                    "unknown",
                    f"委托状态为 {mandate.status}",
                    policy.condition_key,
                ),
                "",
                policy,
            )
        if mandate.current_revision != job.mandate_revision:
            return (
                _Outcome(
                    "suppress",
                    "stale_revision",
                    "unknown",
                    "任务版本已不是当前委托版本",
                    policy.condition_key,
                ),
                "",
                policy,
            )
        if result.stale:
            return (
                _Outcome(
                    "suppress",
                    "stale_result",
                    "unknown",
                    "迟到结果不获得新的联系许可",
                    policy.condition_key,
                ),
                "",
                policy,
            )

        # ── 结果完整性 ──────────────────────────────────────────────
        if policy.mode in {"due_reminder", "scheduled_delivery", "periodic_check"} and job.action != policy.mode:
            return _Outcome("suppress", "awaiting_due", "unknown", "定时约定仅在到期任务中获得联系资格", policy.condition_key), "", policy
        if result.outcome != "completed":
            return (
                _Outcome(
                    "suppress",
                    "research_failed",
                    "error",
                    f"研究结果为 {result.outcome}",
                    policy.condition_key,
                    eligible_at=at + timedelta(seconds=policy.error_retry_seconds),
                ),
                "",
                policy,
            )

        # ── 条件评估 ────────────────────────────────────────────────
        outcome, condition = self._evaluate_by_mode(policy, revision.basis, result, at)
        evidence = condition.evidence_refs[0] if condition.evidence_refs else ""

        # ── 时间状态 ────────────────────────────────────────────────
        outcome = self._apply_state_gate(mandate, policy, condition, outcome, at)

        if outcome.decision != "send_candidate":
            return outcome, evidence, policy

        # ── 抑制、合并与自适应 ──────────────────────────────────────
        return (
            self._suppress_or_send(
                policy, mandate, revision, preferences, at, outcome
            ),
            evidence,
            policy,
        )

    def _condition_outcome(
        self, policy: ContactPolicy, basis: Mapping[str, Any], result: ResearchJobResult
    ) -> ConditionOutcome:
        if policy.mode == "due_reminder":
            return ConditionOutcome("met", "到期提醒按约定直接提醒")
        if policy.condition is None and policy.mode == "scheduled_delivery":
            return ConditionOutcome("met", "定时交付按约交付本次成果")
        return evaluate_condition(policy.condition, result, basis=basis)

    def _evaluate_by_mode(
        self,
        policy: ContactPolicy,
        basis: Mapping[str, Any],
        result: ResearchJobResult,
        at: datetime,
    ) -> tuple[_Outcome, ConditionOutcome]:
        condition = self._condition_outcome(policy, basis, result)
        key = policy.condition_key

        if policy.mode == "due_reminder":
            return (
                _Outcome("send_candidate", "due_reminder", "met", condition.detail, key),
                condition,
            )

        if policy.mode == "scheduled_delivery":
            # 定时交付即使没有新发现也按约交付；条件结论只作记录。
            return (
                _Outcome(
                    "send_candidate",
                    "scheduled_delivery",
                    condition.result,
                    condition.detail,
                    key,
                ),
                condition,
            )

        if condition.result == "met":
            return (
                _Outcome("send_candidate", "condition_met", "met", condition.detail, key),
                condition,
            )
        if condition.result == "unmet":
            if policy.mode == "periodic_check" or policy.condition is None:
                reason = "no_material_change"
            else:
                reason = "condition_unmet"
            return _Outcome("suppress", reason, "unmet", condition.detail, key), condition
        if condition.result == "error":
            return (
                _Outcome(
                    "suppress",
                    "condition_error",
                    "error",
                    condition.detail,
                    key,
                    eligible_at=at + timedelta(seconds=policy.error_retry_seconds)
                    if policy.error_retry_seconds
                    else None,
                ),
                condition,
            )
        # unknown：进入等待资料 / 有限重试，明确区别于“没有变化”。
        if policy.unknown_retry_seconds:
            return (
                _Outcome(
                    "defer",
                    "condition_unknown",
                    "unknown",
                    condition.detail,
                    key,
                    eligible_at=at + timedelta(seconds=policy.unknown_retry_seconds),
                    expires_at=at
                    + timedelta(seconds=max(policy.unknown_retry_seconds * 4, 60)),
                ),
                condition,
            )
        return (
            _Outcome("suppress", "condition_unknown", "unknown", condition.detail, key),
            condition,
        )

    def _apply_state_gate(
        self,
        mandate: Mandate,
        policy: ContactPolicy,
        condition: ConditionOutcome,
        candidate: _Outcome,
        at: datetime,
    ) -> _Outcome:
        """记录条件时间状态，并按 notify_on / sustain 决定这次是否真的联系。

        unknown / error 不写入状态：未知不是“已经离开条件”，不能把持续满足
        的计时清零，也不能因为一次资料缺失就重新提醒。
        """

        if policy.mode not in {"condition", "periodic_check"}:
            return candidate
        if condition.result not in {"met", "unmet"}:
            return candidate

        key = policy.condition_key
        prior = self.store.get_condition_state(mandate.mandate_id, key)
        entering = condition.result == "met" and (
            prior is None or prior.state != "met"
        )
        if condition.result == "met":
            state_since = at if entering else prior.state_since  # type: ignore[union-attr]
            episodes = (prior.met_episodes if prior else 0) + (1 if entering else 0)
            last_met_at = at
        else:
            leaving = prior is None or prior.state != "unmet"
            state_since = at if leaving else prior.state_since  # type: ignore[union-attr]
            episodes = prior.met_episodes if prior else 0
            last_met_at = prior.last_met_at if prior else None
        state = ConditionState(
            mandate_id=mandate.mandate_id,
            condition_key=key,
            state=condition.result,
            state_since=state_since,
            met_episodes=episodes,
            last_met_at=last_met_at,
            last_evaluated_at=at,
        )
        self.store.save_condition_state(state)

        if candidate.decision != "send_candidate":
            return candidate

        if policy.sustain_seconds:
            ready_at = state_since + timedelta(seconds=policy.sustain_seconds)
            if at < ready_at:
                return _Outcome(
                    "defer",
                    "sustain_pending",
                    "met",
                    f"条件已满足，等待持续 {policy.sustain_seconds} 秒",
                    key,
                    eligible_at=ready_at,
                )

        if policy.notify_on == "level":
            return candidate
        if policy.notify_on == "first_entry":
            # 第一次进入期间的后续报价也不能重复创建联系意图。
            # sustain_pending不算已联系；静默时段的待投递意图则已占资格。
            previous = self.store.find_recent_contact_decision(
                mandate.mandate_id, since=mandate.created_at, condition_key=key)
            quiet = self.store.find_recent_contact_decision(
                mandate.mandate_id, since=mandate.created_at, condition_key=key,
                kinds=("defer",), reason_codes=("quiet_hours",))
            if episodes > 1 or previous is not None or quiet is not None:
                return _Outcome(
                    "suppress",
                    "not_first_entry",
                    "met",
                    "该条件此前已经满足过，首次进入提醒不再重复",
                    key,
                )
            return candidate
        if policy.notify_on == "transition":
            if not entering:
                return _Outcome(
                    "suppress",
                    "state_unchanged",
                    "met",
                    "条件持续满足，不是新的进入",
                    key,
                )
            return candidate
        # reentry：必须是“曾经满足过 → 离开 → 再次进入”。
        if not (prior is not None and prior.state == "unmet" and prior.met_episodes >= 1):
            return _Outcome(
                "suppress",
                "not_reentry",
                "met",
                "尚未完成一次“满足→离开→重新进入”的完整过程",
                key,
            )
        if policy.reentry_after_seconds and prior.last_met_at is not None:
            ready_at = prior.last_met_at + timedelta(
                seconds=policy.reentry_after_seconds
            )
            if at < ready_at:
                return _Outcome(
                    "suppress",
                    "reentry_too_soon",
                    "met",
                    "距上次满足时间过短，暂不视为重新进入",
                    key,
                    eligible_at=ready_at,
                )
        return candidate

    def _suppress_or_send(
        self,
        policy: ContactPolicy,
        mandate: Mandate,
        revision,
        preferences: NotificationPreferences | None,
        at: datetime,
        candidate: _Outcome,
    ) -> _Outcome:
        key = candidate.condition_key

        snoozes = self.store.list_active_snoozes(
            principal_id=mandate.principal_id,
            instance_id=mandate.instance_id,
            mandate_id=mandate.mandate_id,
            condition_key=key,
            now=at,
        )
        if snoozes:
            until = max(item.until for item in snoozes)
            return _Outcome(
                "suppress",
                "snoozed",
                candidate.condition_result,
                "用户暂缓了该类联系",
                key,
                eligible_at=until,
            )

        if policy.applies_cooldown and policy.cooldown_seconds:
            since = at - timedelta(seconds=policy.cooldown_seconds)
            recent = self.store.find_recent_contact_decision(
                mandate.mandate_id, since=since, condition_key=key
            )
            # 点位提醒的最短间隔到期即允许再入，其他委托保留原有窗口口径。
            if recent is not None and (recent.created_at > since or not is_index(revision.scope)):
                return _Outcome(
                    "suppress",
                    "cooldown_active",
                    candidate.condition_result,
                    f"冷却期内已联系过（{recent.decision_id}）",
                    key,
                    eligible_at=recent.created_at + timedelta(seconds=policy.cooldown_seconds),
                )

        if policy.merge_window_seconds:
            since = at - timedelta(seconds=policy.merge_window_seconds)
            recent = self.store.list_recent_contact_decisions(
                mandate.mandate_id, since=since, condition_key=key
            )
            anchor = select_merge_anchor(recent, at)
            if anchor is not None:
                return _Outcome(
                    "aggregate",
                    "merged_with_recent",
                    candidate.condition_result,
                    f"与 {anchor.decision_id} 合并展示（窗口内 {len(recent)} 条）",
                    key,
                )

        # 自适应消推只处理软消息候选；到期提醒、定时交付、未知/错误和
        # 持仓风险不会走到这里。shadow 只记录，不改变决定。
        from ..notifications.adaptive import evaluate_contact

        adaptive = evaluate_contact(
            self.store, mandate, revision, policy, candidate, at
        )
        if adaptive.get("action") == "suppress":
            reason = (
                "adaptive_quota"
                if adaptive.get("reason") in {"daily_cap", "weekly_cap"}
                else "adaptive_low_priority"
            )
            return _Outcome(
                "suppress",
                reason,
                candidate.condition_result,
                str(adaptive.get("detail") or "自适应消推暂不联系"),
                key,
                adaptive=adaptive,
            )

        quiet = policy.quiet_hours
        if quiet is None and preferences is not None and preferences.quiet_hours:
            try:
                quiet = parse_quiet_hours(preferences.quiet_hours)
            except ContactPolicyError:
                quiet = None
        if quiet is not None:
            timezone_name = (
                preferences.timezone if preferences is not None else DEFAULT_TIMEZONE
            )
            try:
                until = quiet_hours_until(quiet, at, timezone_name)
            except ContactPolicyError:
                until = None
            if until is not None:
                return _Outcome(
                    "defer",
                    "quiet_hours",
                    candidate.condition_result,
                    "处于静默时段，顺延投递",
                    key,
                    eligible_at=until,
                    adaptive=adaptive,
                )

        return _Outcome(
            "send",
            candidate.reason_code,
            candidate.condition_result,
            candidate.detail,
            key,
            eligible_at=at,
            adaptive=adaptive,
        )

    # ── 投递 ────────────────────────────────────────────────────────

    def _dispatch(self, decision: ContactDecision) -> None:
        if decision.decision != "send" or self.dispatcher is None:
            return
        try:
            record = self.dispatcher.dispatch(decision)
        except Exception as exc:  # 投递失败只记录，不回滚决定
            record = ContactRecord(
                decision_id=decision.decision_id,
                channel="unknown",
                status="failed",
                detail=str(exc),
            )
        self.store.save_contact_record(record)


def _new_decision_id() -> str:
    return f"DEC_{secrets.token_hex(16)}"
