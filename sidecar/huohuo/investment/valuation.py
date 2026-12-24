"""当前主体投资事实的账户读模型；只查询公开代码，不持久化第二套账户。"""
from collections import Counter
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from zoneinfo import ZoneInfo
from ..market.contracts import number, source_time
from .instruments import instrument
from .listed import is_listed_code

CN=ZoneInfo('Asia/Shanghai')

def decimal(value):
    n=number(value)
    return Decimal(str(value)) if n is not None and not isinstance(value,bool) else None

def metric(value=None,status='unavailable',reason=''):
    return {'value':float(value.quantize(Decimal('.01'),rounding=ROUND_HALF_UP)) if value is not None else None,
            'status':status,'reason':reason,'currency':'CNY'}

def dated(value):
    stamp=source_time(value)
    return datetime.fromisoformat(stamp).astimezone(CN) if stamp else None

def _position_quotes(positions, quotes, total):
    """Local display only. Reuse exactly the validated prices behind the totals."""
    def rounded(n):
        return float(n.quantize(Decimal(".01"),rounding=ROUND_HALF_UP)) if n is not None else None

    details = {}
    for code, position in positions.items():
        row = quotes.get(code)
        if not row or row["stale"]:
            continue
        price = decimal(row["price"])
        previous = decimal(row.get("previous_close"))
        cost, quantity = decimal(position.get("cost_price")), decimal(position["quantity"])
        value = price * quantity
        details[code] = {
            "price":float(price),
            "change_percent":rounded((price-previous)*100/previous) if previous and previous > 0
                and row["units"].get("previous_close") == "CNY/share" else None,
            "value":rounded(value), "weight_percent":rounded(value*100/total) if total and total > 0 else None,
            "profit":rounded((price-cost)*quantity) if cost is not None else None,
            "profit_percent":rounded((price-cost)*100/cost) if cost and cost > 0 else None,
        }
    return details


def _holding_quote(position, row, price):
    """仅投影账户已准入的场内价。涨跌幅按同一行的有效昨收计算，单位为百分数。"""
    previous = decimal(row.get('previous_close'))
    change = None
    if previous is not None and previous > 0 and row['units'].get('previous_close') == 'CNY/share':
        change = number((price - previous) * 100 / previous)
    return {'entity_id': position.get('entity_id'), 'identity_version': position.get('identity_version'),
            'price': float(price), 'pct_change': change}


def summary_sources(sources):
    """The local holdings table can show prices. Saved and chat summaries keep provenance only."""
    return [{key:value for key,value in row.items() if key not in ('price','pct_change')} for row in sources]


def account_view(facts,market,*,now=None,chat=False):
    now=now or datetime.now(timezone.utc)
    today=now.astimezone(CN).date()
    positions={p['ticker']:p for p in facts['holdings']}
    descriptions={p.get('position_ticker',p['ticker']):p for p in facts.get('trades',[])+facts['holdings']}
    current={c:decimal(p['quantity']) for c,p in positions.items()}
    active=[t for t in facts['trades'] if not t.get('voided')]
    trades=[t for t in active if dated(t.get('traded_at')) and dated(t['traded_at']).date()==today]
    daily_reason=''
    if any(not dated(t.get('traded_at')) for t in active):daily_reason='成交时间缺失，无法核对当日基准'
    if any(not t.get('affects_holdings',True) for t in trades):daily_reason='当日有仅补记录的成交，持仓基准待核对'
    trades=[t for t in trades if t.get('affects_holdings',True)]
    net={};cash=Decimal(0)
    for t in trades:
        signed=decimal(t['quantity'])*(1 if t['side']=='buy' else -1)
        # 成交明细显示交易当日的原码，昨仓和现仓必须用同一证券键。
        code=t.get('position_ticker',t['ticker'])
        net[code]=net.get(code,Decimal(0))+signed
        cash+=signed*decimal(t['price'])+decimal(t.get('fees',0))
    opening={c:current.get(c,Decimal(0))-net.get(c,Decimal(0)) for c in current.keys()|net.keys()}
    if any(q<0 for q in opening.values()):daily_reason='当日成交与当前持仓无法对齐，昨收持仓基准待核对'
    for c,p in positions.items():
        stamp=dated(p.get('position_time'))
        if c not in net and (not stamp or stamp.date()>=today):daily_reason='持仓确认时点不足以确定昨收数量'
    for c in facts.get('corrections',[]):
        stamp=dated(c.get('effective_at'))
        before=(c.get('before') or {}).get('quantity',0);after=(c.get('after') or {}).get('quantity',0)
        if before!=after and (not stamp or stamp.date()>=today):daily_reason='当日手工校正过持仓数量，昨收基准待核对'
    needed=sorted(c for c in opening.keys()|current.keys() if current.get(c,0)>0 or opening.get(c,0)>0)
    quotes={};warnings=[];sources=[];quote_status='not_requested'
    supported = [c for c in needed if not is_listed_code(c)]
    if len(supported) != len(needed):
        warnings.append('北交所持仓暂未纳入账户行情，保留数量和成本。')
    if len(supported)>20:
        quote_status='limit'
        warnings.append('本次账户行情最多覆盖20只证券，当前持仓超出边界，未展示部分合计')
    elif supported:
        try:
            request={'operation':'quotes','codes':supported,'asset_scope':'investment'}
            result=market.query(request)
            warnings.extend(result.get('warnings',[]))
            quote_status=result['status'] if result.get('status') in ('ok','empty') else 'error'
            rows=result.get('data',{}).get('items',[]) if quote_status=='ok' else []
            counts=Counter(r.get('code') for r in rows)
            for row in rows:
                code=row.get('code');stamp=dated(row.get('as_of'));price=decimal(row.get('price'))
                if code not in supported or counts[code]!=1 or not stamp or not price or price<=0 or row.get('units',{}).get('price')!='CNY/share':continue
                description=descriptions.get(code,{})
                legacy=instrument(code)
                strict=bool(description.get('instrument_key') or legacy['asset_type']=='fund')
                if row.get('price_type') not in (('exchange_last','exchange_close') if strict else (None,'exchange_last','exchange_close')):continue
                if row.get('currency') not in (('CNY',) if strict else (None,'CNY')):continue
                if row.get('adjustment') not in (('none','unadjusted') if strict else (None,'none','unadjusted')):continue
                expected=description.get('instrument_key') or legacy['exchange']+':'+code
                if (strict and row.get('instrument_key')!=expected) or (row.get('instrument_key') and row['instrument_key']!=expected):continue
                if description.get('currency') not in (None,'unknown','CNY'):continue
                if (stamp-now.astimezone(CN)).total_seconds()>30:continue
                row=dict(row,stale=bool(result.get('stale') or row.get('stale') or (now.astimezone(CN)-stamp).total_seconds()>180))
                quotes[code]=row
                source = {
                    **{k:row[k] for k in ('connection_id','source_revision','source_execution') if k in row},
                    'code': code, 'instrument_key': row.get('instrument_key'),
                    'source': row.get('source') or result.get('source'),
                    'as_of': row.get('as_of'), 'quote_as_of': row.get('as_of'),
                    'fetched_at': row.get('fetched_at') or row.get('observed_at') or result.get('observed_at'),
                    'price_type': row.get('price_type') or 'legacy_exchange_quote',
                    'currency': row.get('currency') or 'CNY', 'unit': row.get('unit') or legacy['quantity_unit'],
                    'adjustment': row.get('adjustment'), 'stale': row['stale'],
                }
                if code in positions:
                    source.update(_holding_quote(positions[code], row, price))
                sources.append(source)
        except Exception:
            quote_status='error'
            warnings.append('行情读取失败，请重试；不表示市值为零')
    missing=[c for c in needed if c not in quotes]
    covered=sum((q*decimal(quotes[c]['price']) for c,q in current.items() if c in quotes),Decimal(0))
    covered_count=sum(1 for c in current if c in quotes)
    fresh_count=sum(1 for c in current if c in quotes and not quotes[c]['stale'])
    coverage={'status':'complete' if fresh_count==len(current) else 'partial' if covered_count else 'unknown',
              'requested_count':len(current),'covered_count':covered_count,'fresh_count':fresh_count,
              'missing_codes':[c for c in current if c not in quotes],
              'stale_codes':[c for c in current if c in quotes and quotes[c]['stale']]}
    market_value=Decimal(0)
    for code,q in current.items():
        if code not in quotes:market_value=None;break
        market_value+=q*decimal(quotes[code]['price'])
    stale=any(quotes[c]['stale'] for c in current if c in quotes)
    mv=metric(market_value,'stale' if stale else 'ok', '旧行情参考，非实时市值' if stale else '按本地持仓数量与来源报价计算') if market_value is not None else metric(reason='持仓行情未完整返回，请重试；未将缺失报价计为零')
    costs=[decimal(p.get('cost_price')) for p in positions.values()]
    cost=metric(sum((current[c]*decimal(p['cost_price']) for c,p in positions.items()),Decimal(0)),'ok','本地已记录持仓成本，不含现金') if all(c is not None for c in costs) else metric(reason='持仓成本待补全')
    pnl=-cash
    for code,quantity in opening.items():
        row=quotes.get(code)
        if current.get(code,0)==0 and quantity==0:continue
        if not row or dated(row.get('as_of')).date()!=today:
            daily_reason=daily_reason or '当日行情尚未完整返回，不能用上一交易日报价代替';break
        latest_trade=max((dated(t['traded_at']) for t in trades if t['ticker']==code),default=None)
        if latest_trade and dated(row['as_of'])<latest_trade:
            daily_reason=daily_reason or '报价早于当日成交，等待更新行情';break
        previous=decimal(row.get('previous_close'))
        if quantity>0 and (previous is None or previous<=0 or row.get('units',{}).get('previous_close')!='CNY/share'):
            daily_reason=daily_reason or '昨收价格缺失或单位未核验';break
        pnl+=current.get(code,Decimal(0))*decimal(row['price'])-quantity*(previous or Decimal(0))
    daily=metric(reason=daily_reason) if daily_reason else metric(pnl,'stale' if any(r['stale'] for r in quotes.values()) else 'ok','按昨收数量、当前报价、当日已记录成交与费用计算；不含未录入分红税费')
    return {'fact_version':facts['version'],'observed_at':now.isoformat(),'holdings_status':facts['holdings_status'],
            **({} if chat else {'position_quotes':_position_quotes(positions,quotes,market_value if not stale else None)}),
            'holdings_count':len(positions),'watchlist_count':len(facts['watchlist']),
            'market_value':mv,'covered_market_value':metric(covered,'stale' if coverage['stale_codes'] else 'ok','仅已覆盖证券，不是账户总值') if covered_count or not current else metric(reason='无可用场内报价'),
            'coverage':coverage,'daily_coverage':{'status':'unknown' if daily['value'] is None else 'partial' if daily['status']=='stale' else 'complete','reason':daily['reason']},
            'holding_cost':cost,'daily_pnl':daily,'quote_status':quote_status,
            'sources':summary_sources(sources) if chat else sources,'missing_codes':missing,
            'warnings':warnings,'scope_note':'按已录入的持仓统计。'}
