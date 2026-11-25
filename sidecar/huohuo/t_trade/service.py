"""低吸提醒触发的做T观察。

本模块只做三件事：在低吸到价决定成立后建立一个派生价格委托、在该委托
命中时记录“已触发”、在窗口结束或来源委托失效时结束观察。它不创建成交、
不改持仓、不自动下单，也不绕过正式联系资格。
"""
from __future__ import annotations

import json
import math
import re
import secrets
from datetime import datetime, time as dtime, timedelta, timezone
from zoneinfo import ZoneInfo

from ..contracts import Invalid, canonical, text
from ..execution import Conflict, digest
from ..research_partner.commands import MandateCreateRequest, MandateStatusRequest
from ..research_partner.contact_rules import compile_rule
from ..research_partner.schedules import WeekdayCalendar
from ..research_partner.sources import trigger

ZONE = ZoneInfo('Asia/Shanghai')
DEFAULT_SURGE_PERCENT = 3.0
MIN_SURGE_PERCENT = 0.5
MAX_SURGE_PERCENT = 20.0
MAX_ACTIVE_WATCHES = 20
WATCH_CLOSE_HOUR = 15

CREATE_FIELDS = {
    'request_key', 'session_id', 'confirmation_id', 'ticker', 'buy_below',
    'surge_percent', 'quantity', 'goal', 'contact_note',
}
CREATE_REQUIRED = {'request_key', 'session_id', 'confirmation_id', 'ticker', 'buy_below'}
CANCEL_FIELDS = {'watch_id', 'request_key'}
DISABLE_FIELDS = {'mandate_id', 'request_key'}


def _number(value, name, low, high):
    if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
        raise Invalid(f'{name}须为 {low} 至 {high} 的有限数值')
    return float(value)


class TTradeReminders:
    """低吸到价后的有限窗口做T观察；状态与回执落在业务库。"""

    def __init__(self, core):
        self.core = core
        self.store = core.store
        self.store.t_trade = self

    # ── 创建与取消 ────────────────────────────────────────────────

    def create(self, principal, body):
        if not isinstance(body, dict) or not CREATE_REQUIRED <= set(body) or set(body) - CREATE_FIELDS:
            raise Invalid('做T提醒字段无效')
        key = text(body['request_key'], 'request key', 200)
        session = text(body['session_id'], 'session', 200)
        confirmation = text(body['confirmation_id'], 'confirmation id', 200)
        ticker = body['ticker']
        if not isinstance(ticker, str) or not re.fullmatch(r'[0-9]{6}', ticker):
            raise Invalid('请提供六位沪深 A 股代码')
        exchange = self._exchange(ticker)
        buy_below = _number(body['buy_below'], '低吸价', 0.01, 1_000_000)
        surge = _number(body.get('surge_percent', DEFAULT_SURGE_PERCENT), '做T观察涨幅', MIN_SURGE_PERCENT, MAX_SURGE_PERCENT)
        quantity = body.get('quantity')
        if quantity is not None:
            if type(quantity) is not int or not 100 <= quantity <= 10_000_000 or quantity % 100:
                raise Invalid('参考数量须为 100 至 1000 万股，且为 100 股的整数倍')
        goal = body.get('goal')
        if goal is not None:
            goal = text(goal, 'goal', 4000)
        note = body.get('contact_note')
        if note is not None:
            note = text(note, 'contact note', 1000)
        fingerprint = digest(body)
        entity_id = f'SEC:CN:A:{ticker}'
        scope = {'entity_id': entity_id, 'exchange': exchange, 'operation': 'market_quote'}
        low_rule = {
            'mode': 'condition',
            'condition': {'type': 'numeric', 'metric': 'price', 'operator': '<=', 'threshold': buy_below},
            'notify_on': 'first_entry',
            'cooldown_minutes': 0,
        }
        policy = compile_rule(low_rule, scope, ['app'])
        with self.store.transaction():
            db = self._db()
            old = db.execute('SELECT * FROM entity_mandate_receipts WHERE principal=? AND request_key=?', (principal, key)).fetchone()
            if old:
                if old['fingerprint'] != fingerprint:
                    raise Conflict('request key reused')
                return self.core.get(principal, old['mandate_id'])
            confirmed = self.core.entities.validate(principal, session, confirmation, entity_id, 'market_quote')
            confirmed_entity = confirmed.get('execution_entity_id') or confirmed.get('entity_id')
            if confirmed_entity != entity_id or 'market_quote' not in confirmed.get('operations', []):
                raise Invalid('实体确认不包含该股票的行情范围，请重新确认')
            for row in self._active_low_buys(principal):
                marker = self._marker(row['basis_json'])
                if marker and marker.get('ticker') == ticker:
                    raise Invalid('已有该股票的低吸提醒；请先查看，或结束原有提醒后再创建')
            label = str(confirmed.get('label') or ticker)
            marker = {
                'kind': 'low_buy',
                'enabled': True,
                'ticker': ticker,
                'buy_below': buy_below,
                'surge_percent': surge,
                'quantity': quantity,
                'channel': 'app',
            }
            goal = goal or (
                f'{label}（{ticker}）低吸提醒：价格不高于 {buy_below:.2f} 元时提醒一次；'
                f'若随后较提醒价上涨 {surge:g}%，再提醒做T观察。只提醒，不交易。'
            )
            note = note or '低吸到价后在应用内提醒；随后快速拉升时再提醒一次做T观察。只提醒，不交易，不修改持仓。'
            view = self.core.service.create(self.core.context(principal), MandateCreateRequest(
                goal=goal,
                scope=scope,
                triggers=trigger(scope, policy),
                contact_policy=policy,
                subjects=[{'entity_id': entity_id}],
                basis={
                    'contact_note': note,
                    'contact_rule': low_rule,
                    'fact_version': 'none',
                    'entity_confirmation': confirmed,
                    't_trade': marker,
                },
                source_session_id=session,
                idempotency_key=key,
            ))
            mid = view['mandate']['mandate_id']
            db.execute('INSERT INTO entity_mandate_receipts VALUES(?,?,?,?)', (principal, key, fingerprint, mid))
            db.execute('INSERT OR IGNORE INTO mandate_generation VALUES(?,0)', (mid,))
            self.core.sources.catch_up(principal, mid)
            return self.core.get(principal, mid)

    def cancel(self, principal, body):
        if not isinstance(body, dict) or set(body) != CANCEL_FIELDS:
            raise Invalid('取消做T观察字段无效')
        watch_id = text(body['watch_id'], 'watch id', 200)
        key = text(body['request_key'], 'request key', 200)
        fingerprint = digest(body)
        with self.store.transaction():
            db = self._db()
            old = db.execute('SELECT * FROM mandate_controls WHERE principal=? AND key=?', (principal, key)).fetchone()
            if old:
                if old['fingerprint'] != fingerprint:
                    raise Conflict('command key reused')
                return json.loads(old['receipt'])
            row = db.execute('SELECT * FROM t_trade_watch WHERE watch_id=? AND principal=?', (watch_id, principal)).fetchone()
            if row is None:
                raise Invalid('做T观察不存在或不属于当前用户')
            if row['status'] in {'armed', 'triggered'}:
                self._close(row, 'cancelled', 'cancelled_by_user')
                row = db.execute('SELECT * FROM t_trade_watch WHERE watch_id=?', (watch_id,)).fetchone()
            result = self._watch_view(row)
            db.execute('INSERT INTO mandate_controls VALUES(?,?,?,?)', (principal, key, fingerprint, canonical(result)))
            return result

    def disable(self, principal, body):
        """结束低吸来源委托，并立即结束其尚未结束的做T观察。"""
        if not isinstance(body, dict) or set(body) != DISABLE_FIELDS:
            raise Invalid('停止低吸提醒字段无效')
        mandate_id = text(body['mandate_id'], 'mandate id', 200)
        key = text(body['request_key'], 'request key', 200)
        fingerprint = digest(body)
        with self.store.transaction():
            db = self._db()
            old = db.execute('SELECT * FROM mandate_controls WHERE principal=? AND key=?', (principal, key)).fetchone()
            if old:
                if old['fingerprint'] != fingerprint:
                    raise Conflict('command key reused')
                return json.loads(old['receipt'])
            mandate = self.store.get_mandate_internal(mandate_id)
            if mandate is None or mandate.principal_id != principal:
                raise Invalid('低吸提醒不存在或不属于当前用户')
            revision = self.store.get_revision(mandate_id, mandate.current_revision)
            marker = self._marker(revision.basis) if revision else None
            if not marker or marker.get('kind') != 'low_buy':
                raise Invalid('该委托不是低吸做T提醒')
            if mandate.status != 'ended':
                self.core.service.end(self.core.context(principal), mandate_id, MandateStatusRequest(
                    expected_revision=mandate.current_revision,
                    reason='disabled_by_user',
                    idempotency_key='t-trade-disable:' + digest([mandate_id, mandate.current_revision]),
                ))
                self.core.invalidate(mandate_id)
            watches = db.execute(
                "SELECT * FROM t_trade_watch WHERE source_mandate_id=? AND principal=? "
                "AND status IN ('armed','triggered')",
                (mandate_id, principal),
            ).fetchall()
            for row in watches:
                self._close(row, 'cancelled', 'disabled_by_user')
            result = {
                'ok': True,
                'mandate_id': mandate_id,
                'status': 'ended',
                'cancelled_watches': len(watches),
                'notice': '低吸与做T提醒已停止；历史提醒和联系记录保留。',
            }
            db.execute('INSERT INTO mandate_controls VALUES(?,?,?,?)', (principal, key, fingerprint, canonical(result)))
            return result

    # ── 联系决定与窗口维护 ────────────────────────────────────────

    def observe(self, job, result, decision):
        """在低吸提醒决定成立后建立观察；在观察委托命中后只标记一次。"""
        revision = self.store.get_revision(job.mandate_id, job.mandate_revision)
        if revision is None:
            return
        marker = self._marker(revision.basis)
        if not marker:
            return
        kind = marker.get('kind')
        if kind == 't_watch':
            if decision.condition_result == 'met' and (
                decision.decision == 'send'
                or (decision.decision == 'defer' and decision.reason_code == 'quiet_hours')
            ):
                self._mark_triggered(job.mandate_id)
            return
        if kind != 'low_buy' or marker.get('enabled') is not True:
            return
        scope = revision.scope if isinstance(revision.scope, dict) else {}
        scope_ticker = str(scope.get('entity_id', '')).rsplit(':', 1)[-1]
        if scope.get('operation') != 'market_quote' or marker.get('ticker') != scope_ticker:
            return
        if decision.condition_result != 'met':
            return
        if decision.decision != 'send' and not (
            decision.decision == 'defer' and decision.reason_code == 'quiet_hours'
        ):
            return
        self._arm(job, result, decision, revision, marker)

    def refresh(self):
        """窗口结束、来源委托失效或改约后，结束观察并取消尚未发出的提醒。"""
        now = self.core.repo.clock()
        rows = self._db().execute(
            "SELECT * FROM t_trade_watch WHERE status IN ('armed','triggered')"
        ).fetchall()
        for row in rows:
            source = self._db().execute(
                'SELECT status,current_revision FROM mandates WHERE mandate_id=?',
                (row['source_mandate_id'],),
            ).fetchone()
            if not source or source['status'] != 'tracking':
                self._close(row, 'cancelled', 'source_inactive')
            elif source['current_revision'] != row['source_revision']:
                self._close(row, 'cancelled', 'source_revised')
            elif now >= row['window_end']:
                self._close(row, 'expired', 'window_expired')

    def describe(self, principal, mid, revision):
        """供 get_mandate 附带的只读投影；不替代正式委托详情。"""
        basis = revision.get('basis') if isinstance(revision, dict) else getattr(revision, 'basis', None)
        marker = self._marker(basis)
        if not marker:
            return None
        if marker.get('kind') == 't_watch':
            row = self._db().execute(
                'SELECT * FROM t_trade_watch WHERE mandate_id=? AND principal=?',
                (mid, principal),
            ).fetchone()
            return {
                'kind': 't_watch',
                'source_mandate_id': marker.get('source_mandate_id'),
                'source_decision_id': marker.get('source_decision_id'),
                'watch': self._watch_view(row) if row else None,
                'notice': '做T观察只发送一次应用内提醒，不自动交易；窗口结束或来源委托失效后自动结束。',
            }
        rows = self._db().execute(
            'SELECT * FROM t_trade_watch WHERE source_mandate_id=? AND principal=? '
            'ORDER BY created_at DESC, rowid DESC LIMIT 5',
            (mid, principal),
        ).fetchall()
        return {
            'kind': 'low_buy',
            'enabled': marker.get('enabled') is True,
            'ticker': marker.get('ticker'),
            'buy_below': marker.get('buy_below'),
            'surge_percent': marker.get('surge_percent'),
            'quantity': marker.get('quantity'),
            'watches': [self._watch_view(row) for row in rows],
            'notice': (
                '低吸到价后建立做T观察；只提醒，不交易。'
                'A股 T+1：当日买入的股份当日不能卖出，只有此前已有底仓才支持同日做T。'
            ),
        }

    # ── 建立观察 ──────────────────────────────────────────────────

    def _arm(self, job, result, decision, revision, marker):
        principal = self.store.get_mandate_internal(job.mandate_id).principal_id
        db = self._db()
        if db.execute('SELECT 1 FROM t_trade_watch WHERE source_decision_id=?', (decision.decision_id,)).fetchone():
            return
        now = self.core.repo.clock()
        ticker = marker['ticker']
        label = self._name(revision, ticker)
        buy_below = float(marker['buy_below'])
        surge = float(marker['surge_percent'])
        quantity = marker.get('quantity')
        try:
            reference = self._reference_price(result, buy_below)
            target = round(reference * (1 + surge / 100), 4)
            base, holding = self._holding(principal, ticker)
            suggested = min(quantity, base) if quantity is not None and base is not None else quantity
            window_end, window_basis = self._window_end(now)
            active = db.execute(
                "SELECT count(*) FROM t_trade_watch WHERE principal=? AND status IN ('armed','triggered')",
                (principal,),
            ).fetchone()[0]
            if active >= MAX_ACTIVE_WATCHES:
                raise Invalid(f'同时观察的做T提醒已达上限（{MAX_ACTIVE_WATCHES}）')
            scope = {
                'entity_id': revision.scope['entity_id'],
                'exchange': revision.scope['exchange'],
                'operation': 'market_quote',
            }
            rule = {
                'mode': 'condition',
                'condition': {'type': 'numeric', 'metric': 'price', 'operator': '>=', 'threshold': target},
                'notify_on': 'first_entry',
                'cooldown_minutes': 0,
            }
            policy = compile_rule(rule, scope, ['app'])
            # 未知/错误不自动重试；观察窗口本身就是边界。
            policy.update(unknown_retry_seconds=0, error_retry_seconds=0, max_retries=0)
            t_marker = {
                'kind': 't_watch',
                'source_mandate_id': job.mandate_id,
                'source_decision_id': decision.decision_id,
                'ticker': ticker,
                'reference_price': reference,
                'surge_percent': surge,
                'target_price': target,
                'quantity': quantity,
                'base_quantity': base,
                'holding_status': holding,
                'same_day_eligible': bool(base and base > 0),
                'suggested_quantity': suggested,
                'window_end': window_end,
                'window_basis': window_basis,
                'channel': 'app',
            }
            window_text = datetime.fromtimestamp(window_end, ZONE).strftime('%m-%d %H:%M')
            goal = (
                f'{label}（{ticker}）低吸后做T观察：价格较提醒时 {reference:.2f} 元上涨 {surge:g}% '
                f'（{target:.2f} 元）时应用内提醒一次，观察至 {window_text}（北京时间）收盘。只提醒，不交易。'
            )
            view = self.core.service.create(self.core.context(principal), MandateCreateRequest(
                goal=goal,
                scope=scope,
                triggers=trigger(scope, policy),
                contact_policy=policy,
                subjects=[{'entity_id': scope['entity_id']}],
                basis={
                    'contact_note': '低吸后的做T观察；只提醒，不交易，不修改持仓。',
                    'fact_version': 'none',
                    'entity_confirmation': revision.basis.get('entity_confirmation'),
                    't_trade': t_marker,
                },
                source_session_id=self.store.get_mandate_internal(job.mandate_id).source_session_id,
                idempotency_key='t-watch:' + digest([principal, decision.decision_id]),
            ))
            t_mid = view['mandate']['mandate_id']
            db.execute('INSERT OR IGNORE INTO mandate_generation VALUES(?,0)', (t_mid,))
            try:
                self.core.sources.catch_up(principal, t_mid)
            except Exception:
                # 观察委托已建立；初次回补失败不伪造触发，后续来源仍会路由。
                pass
            db.execute(
                'INSERT INTO t_trade_watch('
                'watch_id,principal,source_mandate_id,source_revision,source_decision_id,mandate_id,'
                'ticker,name,reference_price,surge_percent,target_price,quantity,base_quantity,'
                'holding_status,same_day_eligible,suggested_quantity,window_end,window_basis,'
                'status,detail,created_at,updated_at'
                ') VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,\'armed\',\'\',?,?)',
                (
                    'TTW_' + secrets.token_hex(16), principal, job.mandate_id, job.mandate_revision,
                    decision.decision_id, t_mid, ticker, label, reference, surge, target, quantity,
                    base, holding, 1 if base and base > 0 else 0, suggested, window_end,
                    window_basis, now, now,
                ),
            )
        except Exception as exc:
            self._record_failure(
                principal, job, decision, ticker, label, buy_below, surge, quantity,
                now, str(exc),
            )

    def _record_failure(self, principal, job, decision, ticker, label, buy_below, surge, quantity, now, detail):
        """失败可见且不抹掉已成立的低吸提醒。"""
        window_end, window_basis = self._window_end(now)
        self._db().execute(
            'INSERT INTO t_trade_watch('
            'watch_id,principal,source_mandate_id,source_revision,source_decision_id,mandate_id,'
            'ticker,name,reference_price,surge_percent,target_price,quantity,base_quantity,'
            'holding_status,same_day_eligible,suggested_quantity,window_end,window_basis,'
            'status,detail,created_at,updated_at'
            ') VALUES(?,?,?,?,?,NULL,?,?,?,?,0,?,NULL,\'unavailable\',0,?,?,?,\'failed\',?,?,?)',
            (
                'TTW_' + secrets.token_hex(16), principal, job.mandate_id, job.mandate_revision,
                decision.decision_id, ticker, label, buy_below, surge, quantity, quantity,
                window_end, window_basis, detail[:400], now, now,
            ),
        )

    def _mark_triggered(self, mandate_id):
        now = self.core.repo.clock()
        self._db().execute(
            "UPDATE t_trade_watch SET status='triggered',triggered_at=COALESCE(triggered_at,?),"
            "updated_at=? WHERE mandate_id=? AND status='armed'",
            (now, now, mandate_id),
        )

    # ── 结束、读取与辅助 ──────────────────────────────────────────

    def _close(self, row, status, detail):
        now = self.core.repo.clock()
        mandate = self.store.get_mandate_internal(row['mandate_id']) if row['mandate_id'] else None
        if mandate and mandate.status != 'ended':
            try:
                self.core.service.end(self.core.context(row['principal']), row['mandate_id'], MandateStatusRequest(
                    expected_revision=mandate.current_revision,
                    reason=detail,
                    idempotency_key='t-trade-end:' + digest([row['watch_id'], mandate.current_revision]),
                ))
                self.core.invalidate(row['mandate_id'])
            except Conflict:
                # 下一 tick 再核对，不把未确认的结束写成终态。
                return
        db = self._db()
        if row['mandate_id']:
            db.execute(
                "UPDATE notification_queue SET status='cancelled',detail=?,updated_at=? "
                "WHERE mandate_id=? AND status IN ('queued','deferred','retry')",
                (detail, now, row['mandate_id']),
            )
        db.execute(
            'UPDATE t_trade_watch SET status=?,detail=?,updated_at=? WHERE watch_id=?',
            (status, detail, now, row['watch_id']),
        )

    def _watch_view(self, row):
        if row is None:
            return None
        mandate_status = None
        if row['mandate_id']:
            mandate = self.store.get_mandate_internal(row['mandate_id'])
            mandate_status = mandate.status if mandate else None
        base = row['base_quantity']
        return {
            'watch_id': row['watch_id'],
            'status': row['status'],
            'detail': row['detail'],
            'source_mandate_id': row['source_mandate_id'],
            'source_decision_id': row['source_decision_id'],
            'mandate_id': row['mandate_id'],
            'mandate_status': mandate_status,
            'ticker': row['ticker'],
            'name': row['name'],
            'reference_price': row['reference_price'],
            'surge_percent': row['surge_percent'],
            'target_price': row['target_price'],
            'quantity': row['quantity'],
            'base_quantity': base,
            'holding_status': row['holding_status'],
            'holding_note': self._holding_note(row['holding_status'], base),
            'same_day_eligible': bool(row['same_day_eligible']),
            'suggested_quantity': row['suggested_quantity'],
            'window_end': datetime.fromtimestamp(row['window_end'], ZONE).isoformat(),
            'window_basis': row['window_basis'],
            'created_at': datetime.fromtimestamp(row['created_at'], timezone.utc).isoformat(),
            'triggered_at': (
                datetime.fromtimestamp(row['triggered_at'], timezone.utc).isoformat()
                if row['triggered_at'] else None
            ),
            'notice': '只提醒，不交易；实际可卖数量与交易决定以券商为准。',
        }

    @staticmethod
    def _holding_note(status, base):
        if status == 'recorded_with_base':
            return (
                f'本实例投资记录显示该股底仓 {base} 股，具备同日做T的数量基础；'
                '实际可卖以券商为准。'
            )
        if status == 'recorded_without_position':
            return (
                '本实例投资记录未见该股持仓；若今天才买入，受 A 股 T+1 限制，'
                '最早下一交易日才能卖出。'
            )
        if status == 'not_recorded':
            return (
                '本实例尚无持仓记录，无法确认是否具备同日做T基础；'
                '若今天才买入，受 A 股 T+1 限制。'
            )
        return '读取本实例持仓失败，无法判断是否具备同日做T基础；不要假设已有底仓。'

    def _holding(self, principal, ticker):
        try:
            version, document, _ = self.core.investment._load(principal)
            if not version or not document.get('holdings_recorded'):
                return None, 'not_recorded'
            for row in document.get('default', []):
                if row.get('ticker') != ticker:
                    continue
                quantity = row.get('quantity')
                if type(quantity) in (int, float) and not isinstance(quantity, bool) and quantity > 0:
                    return int(quantity), 'recorded_with_base'
                return 0, 'recorded_without_position'
            return 0, 'recorded_without_position'
        except Exception:
            return None, 'unavailable'

    @staticmethod
    def _reference_price(result, fallback):
        structured = result.structured_result if isinstance(result.structured_result, dict) else {}
        metrics = structured.get('metrics') if isinstance(structured.get('metrics'), dict) else {}
        entry = metrics.get('price') if isinstance(metrics.get('price'), dict) else {}
        value = entry.get('value')
        if (
            type(value) in (int, float) and not isinstance(value, bool)
            and math.isfinite(value) and value > 0
            and entry.get('unit') == 'CNY/share'
        ):
            return float(value)
        # 低吸决定由数值价格条件产生；缺价时不能用阈值冒充成交价。
        raise Invalid('低吸提醒缺少可核对的到价，未建立做T观察')

    def _window_end(self, now):
        if type(now) in (int, float):
            now = datetime.fromtimestamp(now, timezone.utc)
        local = now.astimezone(ZONE)
        calendar = getattr(self.core.service, 'calendar', None)
        if calendar is not None:
            try:
                for offset in range(1, 15):
                    day = local.date() + timedelta(days=offset)
                    if calendar.is_trading_day(day):
                        return datetime.combine(day, dtime(WATCH_CLOSE_HOUR, 0), ZONE).timestamp(), 'calendar'
            except Exception:
                pass
        fallback = WeekdayCalendar()
        for offset in range(1, 15):
            day = local.date() + timedelta(days=offset)
            if fallback.is_trading_day(day):
                return datetime.combine(day, dtime(WATCH_CLOSE_HOUR, 0), ZONE).timestamp(), 'estimated'
        return (now + timedelta(days=2)).timestamp(), 'estimated'

    def _active_low_buys(self, principal):
        return self._db().execute(
            'SELECT m.mandate_id,m.current_revision,r.basis_json FROM mandates m '
            'JOIN mandate_revisions r ON r.mandate_id=m.mandate_id AND r.revision=m.current_revision '
            "WHERE m.principal_id=? AND m.status='tracking'",
            (principal,),
        ).fetchall()

    @staticmethod
    def _marker(basis):
        if isinstance(basis, str):
            try:
                basis = json.loads(basis)
            except ValueError:
                basis = None
        if isinstance(basis, dict):
            marker = basis.get('t_trade')
        else:
            marker = None
        return marker if isinstance(marker, dict) else None

    @staticmethod
    def _name(revision, ticker):
        confirmed = revision.basis.get('entity_confirmation') if isinstance(revision.basis, dict) else None
        label = confirmed.get('label') if isinstance(confirmed, dict) else None
        return str(label or revision.scope.get('name') or ticker)

    @staticmethod
    def _exchange(ticker):
        if re.match(r'^(600|601|603|605|688|689)', ticker):
            return 'SSE'
        if re.match(r'^(000|001|002|003|300|301)', ticker):
            return 'SZSE'
        raise Invalid('当前只支持沪深 A 股代码')

    def _db(self):
        return self.store._connect()
