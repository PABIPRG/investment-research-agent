"""Display-only emphasis for an already delivered, readable in-app decision."""
import math
from datetime import datetime

from ..research_partner.market_freshness import QUOTE_CONTACT_SECONDS
from ..research_partner.errors import StorageUnavailable
from .market_gate import current_for_delivery


def _positive(value):
    return type(value) in (int, float) and math.isfinite(value) and value > 0


def _position(core, row, marker, operator, price, line):
    risk = core.position_risk
    binding = risk.bindings.for_mandate(row['mandate_id'])
    if (not binding or binding['principal'] != row['principal'] or not binding['alive']
            or marker['method_version'] != 'position-risk-v1'
            or any(binding[k] != marker[k] for k in ('ticker', 'kind', 'generation', 'config_key', 'resolved_price'))
            or line != binding['resolved_price']):
        return None
    positions = risk.read_positions(row['principal'])
    if risk.reason(row['mandate_id'], exclude_decision=row['decision_id'], positions=positions):
        return None
    if marker['kind'] == 'take_profit' and operator == '>=' and price >= line:
        return 'clue', 'take_profit', False
    if marker['kind'] == 'stop_loss' and operator == '<=' and price <= line:
        # An edited cost can change what an old stop means. Only accent a strict
        # breach with an unchanged, individually confirmed basis.
        settings, holdings = positions
        cost = holdings[marker['ticker']]['cost_price']
        focus = (marker['ticker'] in settings['overrides'] and price < line
                 and _positive(cost) and price < cost == binding['basis_cost'] == marker['basis_cost'])
        return 'risk', 'stop_loss', focus
    return None


def _intent(core, row, revision, operator, price, line):
    basis = revision.basis
    if 'position_risk' in basis:
        return _position(core, row, basis['position_risk'], operator, price, line)
    if 't_trade' in basis:
        plan = basis['t_trade']
        if (plan['kind'] == 'low_buy' and plan.get('enabled') is True
                and operator == '<=' and line == plan['buy_below'] and price <= line):
            return 'opportunity', 'low_buy', False
        if (plan['kind'] == 't_watch' and operator == '>=' and line == plan['target_price']
                and price >= line and row['expires_at'] <= plan['window_end']):
            return 'opportunity', 't_watch', False
        return None
    return 'clue', 'price_condition', False


def price_emphasis(core, row, now, decision, revision, result):
    """Use the original price snapshot, never the wording or the delivery score."""
    snap = result.get('price_snapshot')
    if not isinstance(snap, dict) or revision.scope.get('operation') != 'market_quote':
        return None
    try:
        condition = revision.contact_policy['condition']
        price, line = snap['price'], condition['threshold']
        if (row['source_kind'] != 'mandate' or row['channel'] != 'app' or row['status'] != 'delivered'
                or not decision['decision_id'] == row['decision_id'] == row['research_decision_id']
                or decision['mandate_id'] != row['mandate_id'] or decision['mandate_revision'] != row['revision']
                or decision['condition_result'] != 'met' or snap['state'] != 'met'
                or condition['type'] != 'numeric' or condition['metric'] != 'price'
                or condition.get('transform', 'value') != 'value' or snap['condition'] != condition
                or snap['field'] != 'price' or not snap['source'] or snap['unit'] != 'CNY/share'
                or result['metrics']['price']['unit'] != 'CNY/share' or not _positive(price) or not _positive(line)
                or snap['source_stale'] is not False or snap.get('delayed') is True
                or result['metrics']['price']['value'] != price):
            return None
        source = datetime.fromisoformat(snap['source_at'])
        if source.tzinfo is None or not _positive(row['expires_at']):
            return None
        at = source.timestamp()
        expires = min(row['expires_at'], at + QUOTE_CONTACT_SECONDS)
        if not at <= now < expires:
            return None
        mid = row['mandate_id']
        mandate = core.store.get_mandate_internal(mid)
        generation = core.store.repositories.mandates.generation(mid)
        if (not mandate or mandate.principal_id != row['principal'] or mandate.status != 'tracking'
                or not mandate.current_revision == row['revision'] == snap['revision']
                or not generation or generation[0] != row['generation']
                or not current_for_delivery(core, row['decision_id'])):
            return None
        intent = _intent(core, row, revision, condition['operator'], price, line)
        if not intent:
            return None
        level, reason, focus = intent
        return {'level': level, 'reason': reason, 'focus': focus, 'value': price,
                'line': line, 'source_at': at, 'expires_at': expires}
    except (KeyError, IndexError, ValueError, TypeError, AttributeError, OverflowError, StorageUnavailable):
        # An old or partial record still has its original message and receipt.
        return None
