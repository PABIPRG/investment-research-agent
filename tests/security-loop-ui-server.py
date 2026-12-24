"""Isolated phase-two UAT: real routes/SQLite, synthetic provider adapters only."""
import os
import json
import sys
import threading
import time
from pathlib import Path
from huohuo import server as api
from huohuo.research_entities import security_search as search
from huohuo.research_entities.resolution import directory

config = json.loads(Path(sys.argv[1]).read_text())
lock = threading.Lock()
mode = 'ok'
quote_mode = 'exchange_last'
rows = [
    {'code':'513180','name':'合成恒生科技ETF','kind':'fund','exchange':'SSE','fund_structure':'etf','exposure_scope':'cross_border'},
    {'code':'510300','name':'合成沪深300ETF','kind':'fund','exchange':'SSE','fund_structure':'etf'},
    {'code':'159915','name':'合成创业板ETF','kind':'fund','exchange':'SZSE','fund_structure':'etf'},
    {'code':'000001','name':'平安银行','kind':'stock','exchange':'SZSE'},
    {'code':'600519','name':'贵州茅台','kind':'stock','exchange':'SSE'},
]

def fail():
    raise TimeoutError('明确合成来源失败')

def suggest(query):
    if mode in ('unavailable','stale'):fail()
    if mode=='partial':return [{**rows[0],'name':'部分失败合成ETF'}]
    return rows

def funds():
    if mode!='ok':fail()
    return [{'基金代码':r['code'],'基金简称':r['name'],'基金类型':'指数型-海外股票' if r['code']=='513180' else '指数型-股票'} for r in rows if r['kind']=='fund']

search.suggest = suggest
search.load_fund_catalog = funds
search.load_catalog = fail
search.load_exchange_catalog = lambda _market: fail()
search.SUGGEST_SOURCE = {'provider':'合成腾讯格式夹具'}
real_search = search.search

def controlled_search(query, *args, **kwargs):
    global mode, quote_mode
    with lock:
        if query == '净值冒价':quote_mode = 'fund_nav'
        if query == '恢复行情':quote_mode = 'exchange_last'
        search.reset_cache()
        mode = 'partial' if '部分失败' in query else 'unavailable' if '全部失败' in query else 'stale' if '过期候选' in query else 'ok'
        if mode=='stale':
            search.fund_catalog(lambda: [{'基金代码':'513180','基金简称':'过期候选ETF','基金类型':'指数型-海外股票'}],
                                now=time.time()-search.TTL-1)
        result = real_search(query, *args, **kwargs)
        result['limitations'].append('当前为合成验收来源，不代表真实市场资料。')
        return result

search.search = controlled_search
api.search_securities = controlled_search
with api.Service(config) as service:
    if os.environ.get('HUOHUO_SECURITY_INV') == '1':
        from datetime import datetime, timezone, timedelta
        import pandas as pd
        from huohuo.research_entities.tool_bridge import IsolatedToolContext
        from huohuo.market.service import MarketData
        def context(repository):
            ctx = IsolatedToolContext(repository)
            def provider(name, **args):
                if name == 'fund_name_em':return pd.DataFrame(funds())
                if name == 'tool_trade_date_hist_sina':return pd.DataFrame({'trade_date':pd.bdate_range('2026-01-01','2026-12-31').date})
                if name == 'fund_etf_hist_sina':
                    return pd.DataFrame([{'date':(datetime.now()-timedelta(days=i)).date().isoformat(),'open':1.9,'close':2,'high':2.1,'low':1.8,'volume':1000} for i in range(1,7)])
                if name == 'fund_open_fund_info_em':return pd.DataFrame([{'净值日期':datetime.now().date().isoformat(),'单位净值':1.2}])
                raise AssertionError('未授权合成来源 '+name)
            ctx.call_akshare = provider
            return ctx
        service.research_tools.context_factory = context
        def quote_provider(request):
            stamp=datetime.now(timezone.utc).isoformat()
            items=[{'code':c,'instrument_key':('SSE:' if c.startswith(('5','6')) else 'SZSE:')+c,
                    'price':2 if c.startswith(('5','15')) else 12,'previous_close':1.9 if c.startswith(('5','15')) else 11,
                    'units':{'price':'CNY/share','previous_close':'CNY/share'},'as_of':stamp,'fetched_at':stamp,
                    'price_type':quote_mode if c.startswith(('5','15')) else 'exchange_last','adjustment':'none',
                    'currency':'CNY','unit':'份' if c.startswith(('5','15')) else '股','source':'synthetic_exchange_fixture'} for c in request['codes']]
            return {'status':'ok','data':{'items':items},'source':'synthetic_exchange_fixture','as_of':stamp,'observed_at':stamp,'complete':True,'warnings':['明确合成场内报价，不是真实市场资料']}
        service.market=MarketData(provider=quote_provider)
        service.mandates.market=service.market
        service.market_bridge.market=service.market
    if os.environ.get('HUOHUO_SECURITY_STRATEGY') == '1':
        from huohuo.research_entities.toolbox.context import ToolUnavailable
        from huohuo.strategies.service import Strategies
        snapshots={code:json.loads((Path(__file__).parents[1]/'artifacts/security-loop-phase4'/('public-response-'+code+'.json')).read_text())
                   for code in ('513180','510300','159915','600519')}
        mode_file=Path(config['database']).parent/'strategy-history-mode.json'
        def history(item,start,end):
            if not isinstance(item,dict):raise ToolUnavailable('本验收仅允许完整身份手动策略')
            mode=json.loads(mode_file.read_text()) if mode_file.exists() else 'normal'
            if mode=='unavailable':raise ToolUnavailable('明确受控的场内来源失败；原结果保留')
            value=json.loads(json.dumps(snapshots[item['code']]))
            value['records']=[r for r in value['records'] if start<=str(r.get('date',r.get('日期')))[:10]<=end]
            if value.get('expected_sessions') is not None:value['expected_sessions']=[d for d in value['expected_sessions'] if start<=d<=end]
            value.update(entity_id=item['entity_id'],instrument_key=item['instrument_key'],
                         snapshot_note='本任务公开来源冻结快照，离线重放；模型与用户事实受控')
            if os.environ.get('HUOHUO_SECURITY_BACKGROUND')=='1':
                delay_file=Path(config['database']).parent/'strategy-delay.json'
                if delay_file.exists():time.sleep(min(float(json.loads(delay_file.read_text())),5))
            if mode=='fund_nav':value['price_type']='fund_nav'
            return value
        if os.environ.get('HUOHUO_SECURITY_BACKGROUND')=='1':
            from datetime import datetime,timezone
            clock_file=Path(config['database']).parent/'strategy-clock.json'
            if not clock_file.exists():clock_file.write_text(json.dumps(datetime(2026,11,30,8,50,tzinfo=timezone.utc).timestamp()))
            def controlled_clock():return float(json.loads(clock_file.read_text()))
            service.repo.clock=controlled_clock
        else:controlled_clock=time.time
        service.strategies=Strategies(service.mandates.store,history=history,clock=controlled_clock)
        service.research_tools.strategies=service.strategies
    # Keep the actual owner so search → resolve → snapshot → confirmation is exercised.
    service.mandates.entities.directory = directory
    def lifetime():
        sys.stdin.buffer.read()
        service.shutdown()
    threading.Thread(target=lifetime, daemon=True).start()
    print('ready', flush=True)
    service.serve_forever(poll_interval=.1)
