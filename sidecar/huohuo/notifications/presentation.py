"""人类可读的通知投影；数据来自正式记录，不解释计算日志，不调用模型。"""
import json
import math
import os
import re
from datetime import datetime
from urllib.parse import urlencode, urlsplit
from zoneinfo import ZoneInfo

from ..research_partner.model_admission import rule_kind
from ..index_quotes import POINT_DIRECTIONS, index_for, point_text
from ..strategies.confirmation import evolution_action_label
from .brief_conclusion import brief_message
from .push.settings import PROVIDERS


def text(value, limit=180):
    return re.sub(r'[\x00-\x1f\x7f]+', ' ', str(value or '')).strip()[:limit]


def price_message(name, value, operator, threshold):
    return {'title': f'{text(name, 32)}到你设定的价位了',
            'body': f'价格已到 {value:.2f} 元，提醒价是 {threshold:.2f} 元。'}


def strategy_signal_message(signal):
    """Confirmed paper fill, not a real trade or an order instruction."""
    side = '买入' if signal.get('side') == 'buy' else '卖出'
    strategy_name = text(signal.get('strategy_name'), 32)
    name = text(signal.get('name') or signal.get('symbol'), 32)
    price = signal.get('price')
    quantity = signal.get('quantity')
    after = signal.get('after_quantity')
    realized = signal.get('realized_pnl')
    lines = [
        f'{signal.get("signal_date", "该交易日")} 收盘形成信号，'
        f'{signal.get("trade_date", "下一交易日")} 开盘按 {float(price):.2f} 元模拟{side} {float(quantity):.2f} 股。',
        f'策略虚拟持仓：本次后 {float(after):.2f} 股。',
    ]
    if signal.get('side') == 'sell' and type(realized) in (int, float):
        lines.append(f'本次模拟已实现盈亏 {float(realized):+.2f} 元（未计费用、滑点和涨跌停约束）。')
    lines.append('仅为研究模拟，不修改真实持仓，也未执行交易。')
    return {'title': f'{strategy_name}：{name}触发{side}信号', 'body': '\n'.join(lines)}


def evolution_preview_message(strategy_name, preview, applied=False):
    actions = preview.get('actions') if isinstance(preview, dict) else None
    actions = actions if isinstance(actions, list) else []
    summary = '、'.join(evolution_action_label(item) for item in actions if isinstance(item, dict))
    summary = summary or '待确认的演进调整'
    if applied:
        return {
            'title': f'{text(strategy_name, 32)}：自进化已自动应用',
            'body': (
                f'已按用户预先确认的策略自动应用 {len(actions)} 项演进动作：{summary}。\n'
                '程序已核验预案版本、时效与当前策略状态；本条只保留在应用内，可打开「验证与演进」查看结果和审计记录。'
            ),
        }
    return {
        'title': f'{text(strategy_name, 32)}：自进化预案待确认',
        'body': (
            f'已生成 {len(actions)} 项预案动作：{summary}。\n'
            '预案尚未应用；本条只保留在应用内，请打开「验证与演进」核对来源、版本和每项动作后再确认。'
        ),
    }


def t_trade_message(name, value, marker):
    reference = marker.get('reference_price')
    surge = marker.get('surge_percent')
    if type(reference) not in (int, float) or not math.isfinite(reference) or reference <= 0:
        return {'title': f'{text(name, 32)}到了做T观察线',
                'body': '低吸提醒后的价格已达到你设定的做T观察幅度。'}
    pct = (value / reference - 1) * 100
    surge = float(surge) if type(surge) in (int, float) and math.isfinite(surge) else 0.0
    status = marker.get('holding_status')
    base = marker.get('base_quantity')
    if status == 'recorded_with_base':
        holding = f'本实例投资记录显示该股底仓 {base} 股；实际可卖以券商为准。'
    elif status == 'recorded_without_position':
        holding = '本实例投资记录未见该股持仓；若今天才买入，受 A 股 T+1 限制，最早下一交易日才能卖出。'
    elif status == 'not_recorded':
        holding = '本实例尚无持仓记录，无法确认是否具备同日做T基础；若今天才买入，受 A 股 T+1 限制。'
    else:
        holding = '读取本实例持仓失败，无法判断是否具备同日做T基础；不要假设已有底仓。'
    window = marker.get('window_end')
    if type(window) in (int, float) and math.isfinite(window):
        clock = datetime.fromtimestamp(window, ZoneInfo('Asia/Shanghai')).strftime('%m-%d %H:%M')
        window_text = f'观察窗口至 {clock}（北京时间）收盘，到期自动结束。'
        if marker.get('window_basis') == 'estimated':
            window_text += '交易日历暂不可用，按工作日估算。'
    else:
        window_text = '观察窗口有限，到期自动结束。'
    quantity = marker.get('suggested_quantity')
    quantity_text = f'你设置的参考数量是 {quantity} 股；' if quantity else ''
    body = (
        f'价格从提醒时 {reference:.2f} 元升至 {value:.2f} 元（{pct:+.1f}%），'
        f'达到你设定的 {surge:g}% 做T观察线。\n'
        f'{holding}\n'
        f'{quantity_text}{window_text}\n'
        '做T可能卖出后无法买回，并产生交易成本和税费。'
    )
    return {'title': f'{text(name, 32)}低吸后拉升，到了做T观察线', 'body': body}


def name_for(revision):
    scope, basis = revision.scope, revision.basis
    confirmed=basis.get('entity_confirmation')
    label = confirmed.get('label') if isinstance(confirmed,dict) else None
    return text(label or scope.get('name') or scope.get('entity_id', '').split(':')[-1] or '这项研究', 32)


def decision_message(store, decision_id, *, research_only=False, app_context=None):
    db = store.repositories
    d = db.notifications.decision(decision_id)
    revision = store.get_revision(d['mandate_id'], d['mandate_revision'])
    name = name_for(revision)
    from ..data_plane.mandate_reads import allowed, UNAVAILABLE
    if not allowed(store,d["job_id"]):
        return {"title":name,"body":UNAVAILABLE}
    condition = revision.contact_policy.get('condition') or {}
    if not isinstance(condition,dict):condition={}
    results = [
        (row, json.loads(row['structured_result_json']))
        for row in db.jobs.results(d['job_id'])
    ]
    results = [(row, value) for row, value in results if isinstance(value, dict)]
    if d['evidence_ref']:
        results = [(row, value) for row, value in results if
                   d['evidence_ref'] == row['evidence_batch_id'] or d['evidence_ref'] in value.get('evidence_ids', [])]
    saved, result = results[0] if len(results) == 1 else (None, {})
    message = _render_decision(store, d, revision, name, condition, saved, result, research_only)
    if app_context and saved and message:
        from .emphasis import price_emphasis
        cue = price_emphasis(*app_context, d, revision, result)
        if cue:
            message['emphasis'] = cue
            position = revision.basis.get('position_risk')
            if position and position.get('name'):
                name = f"{text(position['name'], 32)}（{position['ticker']}）"
            if cue['reason'] == 'stop_loss':
                action = '跌破' if cue['value'] < cue['line'] else '触及'
                message['title'] = f'{name}{action}止损线'
            elif cue['reason'] == 'take_profit':
                message['title'] = f'{name}触及止盈线'
            elif cue['reason'] == 'low_buy':
                message['title'] = f'{name}到达低吸观察价'
    return message


def _render_decision(store, d, revision, name, condition, saved, result, research_only):
    metrics=result.get('metrics')
    entry = metrics.get('price') if isinstance(metrics,dict) else None
    if not isinstance(entry,dict):entry={}
    value, threshold = entry.get('value'), condition.get('threshold')
    index = index_for(revision.scope)
    if (index and d['condition_result'] == 'met' and entry.get('unit') == 'point'
            and condition.get('unit') == 'point' and condition.get('metric') == 'price'
            and type(value) in (int, float) and type(threshold) in (int, float)
            and math.isfinite(value) and math.isfinite(threshold)):
        direction = POINT_DIRECTIONS[condition['operator']]
        return None if research_only else {
            'title': f'{index.name}达到提醒点位',
            'body': f'{index.name}报 {point_text(value)} 点，已满足“{direction} {point_text(threshold)} 点”的提醒条件。'}
    marker = revision.basis.get('t_trade') if isinstance(revision.basis, dict) else None
    if (isinstance(marker, dict) and marker.get('kind') == 't_watch'
            and d['condition_result'] == 'met'
            and type(value) in (float, int) and math.isfinite(value)):
        return None if research_only else t_trade_message(name, value, marker)
    if (d['condition_result']=='met' and condition.get('type') == 'numeric' and condition.get('metric') == 'price'
            and condition.get('transform', 'value') == 'value' and entry.get('unit') == 'CNY/share'
            and type(value) in (float, int) and type(threshold) in (float, int)
            and math.isfinite(value) and math.isfinite(threshold)):
        message=price_message(name, value, condition.get('operator'), threshold)
        if condition.get('operator') in {'<','<='} and '首次建仓' in revision.goal and '回落' in revision.goal:
            message['body']+='\n你之前想等回落后再考虑首次建仓，现在可以重新看看是否合适。'
        if isinstance(marker, dict) and marker.get('kind') == 'low_buy' and marker.get('enabled') is True:
            if getattr(store,'source_gateway',None):
                message['body'] += '\n做T观察需要单独确认报价来源。请在低吸委托详情中为本次观察选择资料源，未确认前不会检查后续价格。'
            else:
                message['body'] += '\n如果随后快速拉升，我会按你设定的幅度再提醒一次做T观察；只提醒，不交易。'
        return None if research_only else message
    if d['reason_code'] == 'due_reminder' or (saved and saved['run_id'] == 'reminder:' + d['job_id']):
        return None if research_only else {'title': f'{name}：到约好的提醒时间了', 'body': text(revision.goal, 160)}
    if revision.scope.get('operation') == 'market_brief':
        return brief_message(store.repositories, name, revision.scope, saved, result)
    if not result.get('price_snapshot'):
        completed = saved and saved['outcome'] == 'completed' and not saved['stale']
        summary = result.get('summary') if completed and rule_kind(condition) != 'numeric' else None
        if summary:
            body = text(summary, 501)
            truncated = len(body) > 500
            if body:
                message = {'title': f'{name} · 本次研究结论',
                           'body': body[:499].rstrip() + '…' if truncated else body}
                if research_only and truncated:
                    message['truncated'] = True
                return message
        if saved and saved['outcome'] == 'failed':
            return {'title': f'{name} · 本次研究未完成',
                    'body': text(result.get('error'), 240) or '本次未取得足以形成结论的资料。'}
        if d['reason_code'] == 'scheduled_delivery':
            return {'title': f'{name} · 本次研究结论',
                    'body': '缺少这次执行的可核对研究结果。'}
    if research_only:
        return None
    judgements=result.get('judgements')
    judgement = judgements.get(condition.get('claim', 'notable_change')) if isinstance(judgements,dict) else None
    if not isinstance(judgement,dict):judgement={}
    reason = text(judgement.get('reason') or result.get('summary'), 180)
    return {'title': f'{name}：你关注的研究有了新进展',
            'body': reason or '这次复核达到了你约定的提醒条件，可以查看具体变化和依据。'}


def execution_conclusion(store, execution_id):
    row = store.repositories.notifications.execution_decision(execution_id)
    return decision_message(store, row['decision_id'], research_only=True) if row else None


def product_link(target, origin=None):
    """仅使用受信 Host 或操作员配置的公开地址；不从模型或正文推断，不携带凭据。"""
    origin = origin if origin is not None else os.environ.get('HUOHUO_PUBLIC_URL', '')
    try:
        parsed = urlsplit(origin)
        _=parsed.port
        if (parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password
                or parsed.path not in ('', '/') or parsed.query or parsed.fragment):
            return None
        params = {k: v for k, v in target.items() if v}
        return f'{parsed.scheme}://{parsed.netloc}/huohuo/open#' + urlencode(params)
    except (ValueError, TypeError):
        return None


def session_email_message(rows):
    if len(rows) == 1:
        return {'title': text(rows[0]['title'], 80), 'body': text(rows[0]['body'], 240)}
    lines = [f"{i}. {text(r['body'] or r['title'], 180)}" for i, r in enumerate(rows[:8], 1)]
    if len(rows) > 8:
        lines.append(f'还有 {len(rows) - 8} 项，请回到对话查看。')
    return {'title': f'火火有 {len(rows)} 项提问或确认等你处理', 'body': '\n'.join(lines)}


def external_message(message, target, channel, origin=None):
    link = product_link(target,origin)
    def bounded(value):
        value = text(value, 501)
        return value[:499].rstrip() + '…' if len(value) > 500 else value

    fallback = '打开火火，在「动态」查看详情。'
    if channel == 'bark' or channel in PROVIDERS:
        # 按渠道上限使用原生点击入口或独立链接，受信链接过长时保留回访提示。
        limit = {'pushover': 512, 'wxpusher': 1000}.get(channel, 2048)
        if link and len(link) > limit:
            link = None
        body = bounded(message['body'])
        return {'title': text(message['title'], 64), 'content': body if link else body + '\n\n' + fallback,
                'return_url': link}

    # 防止研究文本或用户标题被当作渠道 Markdown 指令。
    def escape(value):
        return re.sub(r'([\\`*_{}\[\]()<>#])', r'\\\1', bounded(value))
    body = message['body'] if channel == 'email' else escape(message['body'])
    label = '查看待处理事项' if target.get('attention') else '查看这次提醒'
    ending = (f'{label}：{link}' if channel == 'email' else f'[{label} →]({link})') if link else fallback
    return {'title': text(message['title'], 64) if channel=='email' else escape(message['title']), 'content': body + '\n\n' + ending}
