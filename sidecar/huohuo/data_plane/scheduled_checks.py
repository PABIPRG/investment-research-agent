"""Trading-day schedules use the subscription's own calendar, outside the writer lock."""
from __future__ import annotations

from datetime import datetime, timezone

from ..contracts import Invalid
from ..execution import Conflict
from ..research_partner.schedules import ScheduleService
from .agreement_targets import lookup


def due(store, now):
    # Exclude ordinary clock reminders and plans before the limit. An unavailable
    # calendar must not stop unrelated due reminders from being processed.
    return {s.mandate_id:s for s in store.list_due_schedules(
        now=datetime.fromtimestamp(now,timezone.utc),trading_days_only=True,limit=1000)}


def advance(core, run, target, schedule, calendar):
    """Consume only the exact due instance we reserved before requesting the calendar."""
    store = core.store
    current = store.get_schedule(schedule.schedule_id)
    if current != schedule or current.revision != target.revision or not current.enabled:
        raise Conflict("日程已变化")
    now = datetime.fromtimestamp(core.repo.clock(),timezone.utc)
    run.check()
    run.gateway.ledger.authorize(target.principal,run.sources,target.actions)
    # Unlike a holiday, missing coverage must leave the instance eligible for another check.
    from zoneinfo import ZoneInfo
    calendar.is_trading_day(current.next_due_at.astimezone(ZoneInfo(current.timezone)).date())

    def bind(event):
        run.gateway.ledger.bind(target.principal,target.key,"schedule",event.event_id,run.sources,
                                event.payload,role="filter")
    return ScheduleService(store,calendar=calendar,on_event=bind).scan_one(current,now)


def inputs(store, target, eid):
    if not target.detail.get("trading_days_only") or not eid or not eid.startswith("SCH_"):
        return []
    event = store.get_event(eid)
    if not event or event.hook_type != "schedule.due" or event.payload.get("mandate_id") != target.id:
        raise Invalid("本次没有可核实的日程")
    sources = store.source_gateway.ledger.check(target.principal,"schedule",eid,target.actions,
                                               session=target.key,result=event.payload)
    if any(s.get("agreement") != target.scope_key or s.get("target") != target.key
           or s.get("capability") != "trading_calendar" for s in sources):
        raise Invalid("交易日依据不是当前约定的来源")
    return sources


def reminder_proof(store, row):
    if not getattr(store,"source_gateway",None):
        return []
    policy = store.get_revision(row["mandate_id"],row["mandate_revision"]).contact_policy
    if not (policy.get("schedule") or {}).get("trading_days_only"):
        return []
    target = lookup(store.source_gateway.registry,row["principal_id"],"mandate/"+row["mandate_id"])
    proof = inputs(store,target,row["trigger_event_id"])
    if not target.current or not proof:
        raise Invalid("当前提醒缺少获准的交易日依据")
    return proof


def reminder_allowed(store, queue):
    revision = store.get_revision(queue["mandate_id"],queue["revision"])
    if not (revision.contact_policy.get("schedule") or {}).get("trading_days_only"):
        return True
    source = store.source_gateway
    target = lookup(source.registry,queue["principal"],"mandate/"+queue["mandate_id"])
    proof = source.ledger.check(queue["principal"],"decision",queue["decision_id"],
                                (*target.actions,"notify"),recipient=queue["channel"])
    return target.current and all(s.get("agreement")==target.scope_key for s in proof)
