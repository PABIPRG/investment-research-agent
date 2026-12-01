"""Dynamic stock-pool simulation.

The pool uses one technical rule to decide eligibility, then ranks eligible
members by trailing price momentum at a fixed rebalance interval. Selected
members receive equal target weight. Signals are computed from completed bars
and trades execute at the next bar's open.
"""
from __future__ import annotations

from bisect import bisect_left, bisect_right
from math import isfinite

from .legacy import strategies as calc
from .legacy.strategies_01 import pd_notna


def _positive(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if isfinite(number) and number > 0 else None


def prepare(frames, kind, params, config):
    if len(frames) < 2:
        raise ValueError('动态资产池至少需要两只证券')
    by_symbol = {}
    for code, frame in frames.items():
        rows = {
            str(row['date']): {
                'open': _positive(row.get('open')),
                'close': _positive(row.get('close')),
            }
            for _, row in frame.iterrows()
        }
        by_symbol[str(code)] = rows
    dates = sorted(set.intersection(*(set(rows) for rows in by_symbol.values())))
    if len(dates) < 40:
        raise ValueError('动态资产池至少需要 40 个共同交易日')
    signals = {}
    for code, frame in frames.items():
        series = calc.signal_series(frame, kind, params)
        by_date = {
            str(frame.iloc[index]['date']): int(series.iloc[index])
            for index in range(len(frame))
        }
        signals[str(code)] = by_date
    return {
        'symbols': sorted(by_symbol),
        'dates': dates,
        'rows': by_symbol,
        'signals': signals,
        'config': {
            'top_n': int(config['top_n']),
            'rebalance_days': int(config['rebalance_days']),
            'ranking_days': int(config['ranking_days']),
            'weighting': 'equal',
        },
    }


def _trade(trades, code, side, signal_date, trade_date, price, quantity, before, after, avg_cost):
    if quantity <= 1e-9:
        return before, avg_cost, None
    after = round(after, 8)
    trade = {
        'symbol': code,
        'side': side,
        'signal_date': signal_date,
        'trade_date': trade_date,
        'price': round(price, 4),
        'quantity': round(quantity, 8),
        'before_quantity': round(before, 8),
        'after_quantity': after,
        'realized_pnl': None,
    }
    if side == 'sell' and avg_cost is not None:
        trade['realized_pnl'] = round((price - float(avg_cost)) * quantity, 4)
        trade['ret_pct'] = round((price - float(avg_cost)) / float(avg_cost) * 100.0, 4) if avg_cost else 0.0
    trades.append(trade)
    return after, avg_cost, trade


def simulate(prepared, capital, *, start_date=None, end_date=None, force_close=False):
    dates = prepared['dates']
    start = bisect_left(dates, start_date) if start_date else 0
    if start >= len(dates):
        raise ValueError('资产池跟踪起点晚于可用行情')
    stop = bisect_right(dates, end_date, lo=start) if end_date else len(dates)
    stop = max(start + 1, min(stop, len(dates)))
    config = prepared['config']
    rows = prepared['rows']
    signals = prepared['signals']
    positions = {code: {'qty': 0.0, 'avg_cost': None, 'entry_date': None} for code in prepared['symbols']}
    cash = float(capital)
    trades = []
    curve = {'date': [], 'nav': [], 'daily_return': []}
    rebalances = []
    selected = []
    last_close = {}
    last_equity = float(capital)

    for t in range(start, stop):
        day = dates[t]
        if t > start and (t - start) % config['rebalance_days'] == 0:
            open_prices = {
                code: rows[code][day]['open'] or rows[code][day]['close'] or last_close.get(code)
                for code in prepared['symbols']
            }
            equity_open = cash + sum(
                position['qty'] * open_prices[code]
                for code, position in positions.items()
                if position['qty'] > 0 and open_prices.get(code)
            )
            signal_date = dates[t - 1]
            eligible = []
            for code in prepared['symbols']:
                if int(signals[code].get(signal_date, 0)) != 1:
                    continue
                lookback = max(0, t - 1 - config['ranking_days'])
                start_close = rows[code][dates[lookback]]['close']
                current_close = rows[code][dates[t - 1]]['close']
                if not start_close or not current_close:
                    continue
                eligible.append((current_close / start_close - 1.0, code))
            eligible.sort(key=lambda item: (-item[0], item[1]))
            selected = [code for _, code in eligible[:config['top_n']]]
            target_value = equity_open / len(selected) if selected else 0.0
            rebalances.append({
                'date': day,
                'signal_date': signal_date,
                'selected': list(selected),
                'ranking': [
                    {'symbol': code, 'score_pct': round(score * 100.0, 4)}
                    for score, code in eligible
                ],
            })
            for code in prepared['symbols']:
                price = open_prices.get(code)
                if not price:
                    continue
                before = positions[code]['qty']
                target_qty = target_value / price if code in selected else 0.0
                delta = target_qty - before
                if abs(delta) <= 1e-9:
                    continue
                if delta < 0:
                    sold = min(before, -delta)
                    cash += sold * price
                    after, avg_cost, trade = _trade(
                        trades, code, 'sell', signal_date, day, price, sold, before, before - sold,
                        positions[code]['avg_cost'],
                    )
                    if trade:
                        trade['entry_date'] = positions[code]['entry_date']
                        trade['entry_price'] = round(float(positions[code]['avg_cost']), 4) if positions[code]['avg_cost'] else None
                        trade['exit_date'] = day
                        trade['exit_price'] = round(price, 4)
                    positions[code]['qty'] = after
                    positions[code]['avg_cost'] = avg_cost if after > 0 else None
                    positions[code]['entry_date'] = positions[code]['entry_date'] if after > 0 else None
                else:
                    bought = min(delta, cash / price)
                    if bought <= 1e-9:
                        continue
                    cash -= bought * price
                    old_cost = positions[code]['avg_cost']
                    new_qty = before + bought
                    positions[code]['avg_cost'] = (
                        ((old_cost or price) * before + price * bought) / new_qty
                        if new_qty else None
                    )
                    if before <= 0:
                        positions[code]['entry_date'] = day
                    after, avg_cost, trade = _trade(
                        trades, code, 'buy', signal_date, day, price, bought, before, new_qty,
                        positions[code]['avg_cost'],
                    )
                    positions[code]['qty'] = after
        close_prices = {}
        for code in prepared['symbols']:
            close = rows[code][day]['close'] or last_close.get(code)
            if close:
                close_prices[code] = close
                last_close[code] = close
        equity = cash + sum(
            position['qty'] * close_prices.get(code, last_close.get(code, 0.0))
            for code, position in positions.items()
        )
        last_equity = equity
        curve['date'].append(day)
        curve['nav'].append(round(equity / capital, 8) if capital else 0.0)
        previous = curve['nav'][-2] if len(curve['nav']) > 1 else curve['nav'][-1]
        curve['daily_return'].append(round((curve['nav'][-1] / previous - 1.0) * 100.0, 4) if previous else 0.0)

    final_day = dates[stop - 1]
    if force_close:
        for code, position in positions.items():
            if position['qty'] <= 1e-9:
                continue
            price = last_close.get(code)
            if not price:
                continue
            before = position['qty']
            cash += before * price
            _, _, trade = _trade(trades, code, 'sell', final_day, final_day, price, before, before, 0.0, position['avg_cost'])
            if trade:
                trade['entry_date'] = position['entry_date']
                trade['entry_price'] = round(float(position['avg_cost']), 4) if position['avg_cost'] else None
                trade['exit_date'] = final_day
                trade['exit_price'] = round(price, 4)
            positions[code] = {'qty': 0.0, 'avg_cost': None, 'entry_date': None}
        last_equity = cash
        if curve['nav']:
            curve['nav'][-1] = round(cash / capital, 8) if capital else 0.0
            previous = curve['nav'][-2] if len(curve['nav']) > 1 else curve['nav'][-1]
            curve['daily_return'][-1] = round((curve['nav'][-1] / previous - 1.0) * 100.0, 4) if previous else 0.0

    latest_trades = [trade for trade in trades if trade['trade_date'] == final_day]
    per_symbol = {}
    for code, position in positions.items():
        close = last_close.get(code)
        market_value = position['qty'] * close if position['qty'] and close else 0.0
        per_symbol[code] = {
            'qty': round(position['qty'], 8),
            'avg_cost': position['avg_cost'],
            'entry_date': position['entry_date'],
            'last_close': close,
            'cash': 0.0,
            'equity': round(market_value, 4),
            'signal_intent': 1 if position['qty'] > 0 else 0,
            'transactions': [trade for trade in latest_trades if trade['symbol'] == code],
        }
    return {
        'curve': curve,
        'trades': trades,
        'per_symbol': per_symbol,
        'selected': [code for code, position in positions.items() if position['qty'] > 0],
        'cash': round(cash, 4),
        'equity': round(last_equity, 4),
        'rebalances': rebalances,
        'track_from': dates[start],
        'latest_day': final_day,
    }


def closed_trade_rows(trades, direction):
    rows = []
    for trade in trades:
        if trade.get('side') != 'sell' or trade.get('ret_pct') is None:
            continue
        rows.extend(calc.trades_to_decision_rows([{
            'ticker': trade['symbol'],
            'entry_date': trade.get('entry_date') or trade['trade_date'],
            'entry_price': trade.get('entry_price') or trade['price'],
            'exit_date': trade['trade_date'],
            'exit_price': trade['price'],
            'bars_held': 1,
            'ret_pct': trade['ret_pct'],
            'exit_reason': 'rebalance',
        }], trade['symbol'], direction))
    return rows
