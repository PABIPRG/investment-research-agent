"""隔离策略 UI 验收：真实业务 API/SQLite，显式合成行情；不连接真实模型。"""
import json,math,sys,threading
from datetime import date,datetime,timedelta,timezone
from pathlib import Path
from huohuo.server import Service
from huohuo.research_entities.security_search import search
from huohuo.strategies.service import Strategies
from huohuo.strategies.storage import Documents
import huohuo.server as api

config=json.loads(Path(sys.argv[1]).read_text())
api.search_securities=lambda query:search(query,loader=lambda:[{'code':'600519','name':'贵州茅台'},{'code':'000001','name':'平安银行'}])
clock_file=Path(config['database']).parent/'strategy-ui-clock.json'
clock=[json.loads(clock_file.read_text()) if clock_file.exists() else datetime(2025,10,1,18,tzinfo=timezone.utc).timestamp()]
def history(code,start,end):
    rows=[]
    origin=date(2025,1,1)
    for i in range(600):
        day=(origin+timedelta(days=i)).isoformat()
        if not start<=day<=end:continue
        price=20+4*math.sin(i/7) if i<260 else 20+(i-260)*2
        rows.append({'date':day,'open':price,'close':price+.2,'high':price+1,'low':price-1,'volume':100000+i})
    result={'records':rows,'source':'synthetic:strategy-ui-uat','adjustment':'qfq'}
    if isinstance(code,dict):
        from test_security_strategy import response
        result=response(code,rows,adjustment='qfq')
    return result
with Service(config) as service:
    strategies=Strategies(service.mandates.store,history=history,clock=lambda:clock[0])
    service.strategies=strategies;service.research_tools.strategies=strategies
    docs=Documents(service.mandates.store,config['principal'])
    def seed_strategy(identifier,name,status,verification,kind,params,code,stock_name):
        docs.set('strategies',identifier,{
            'id':identifier,'revision':1,'name':name,'kind':kind,'params':params,
            'symbols':[code],'securities':[{'code':code,'name':stock_name}],
            'status':status,'verification_status':verification,'backtest':{},
            'evolve':{'state':'retired' if status=='retired' else 'active','tier':1},
            'created_at':'2025-09-20T08:00:00+00:00','updated_at':'2025-10-01T08:00:00+00:00',
            'rationale':'隔离布局验收使用合成策略。',
        })
    seed_strategy('STR_UI_ATTENTION','消费电子动量','candidate','insufficient',
                  'momentum',{'n':10},'600519','贵州茅台')
    seed_strategy('STR_UI_WAITING','银行趋势轮动','active','insufficient',
                  'momentum',{'n':3},'000001','平安银行')
    seed_strategy('STR_UI_READY','半导体均线趋势','active','passed',
                  'momentum',{'n':5},'600519','贵州茅台')
    seed_strategy('STR_UI_FAILED','消费电子反转','retired','passed',
                  'momentum',{'n':4},'000001','平安银行')
    for index,day in enumerate(['2025-09-24','2025-09-25','2025-09-26','2025-09-29','2025-09-30']):
        strategies_in_day={'STR_UI_READY':{'nav':1.02,'date':day}}
        if index>=3:
            strategies_in_day['STR_UI_WAITING']={'nav':1.01,'date':day}
        docs.set('shadow_equity',day,{'overall_nav':1.02,'strategies':strategies_in_day})
    seen={r[0] for r in service.mandates.store._connect().execute("SELECT id FROM strategy_runs")}
    commit=strategies.commit
    def controlled_commit(principal,session,body):
        result=commit(principal,session,body)
        if result['run']['id'] not in seen and result['run']['action']=='shadow' and result['run']['status']=='completed':
            clock[0]+=86400
            clock_file.write_text(json.dumps(clock[0]))
        seen.add(result['run']['id'])
        return result
    strategies.commit=controlled_commit
    def stop():sys.stdin.buffer.read();service.shutdown()
    threading.Thread(target=stop,daemon=True).start()
    print('ready: synthetic strategy UI fixture',flush=True)
    service.serve_forever(poll_interval=.1)
