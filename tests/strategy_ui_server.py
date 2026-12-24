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
clock=[json.loads(clock_file.read_text()) if clock_file.exists() else datetime.now(timezone.utc).replace(microsecond=0).timestamp()]
def history(code,start,end):
    rows=[]
    origin=date(2020,1,1)
    for i in range((datetime.fromtimestamp(clock[0],timezone.utc).date()-origin).days+1):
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
        if docs.get('strategies',identifier):return
        docs.set('strategies',identifier,{
            'id':identifier,'revision':1,'name':name,'kind':kind,'params':params,
            'symbols':[code],'securities':[{'code':code,'name':stock_name}],
            'status':status,'verification_status':verification,'backtest':{},'direction':'利好',
            'evolve':{'state':'retired' if status=='retired' else 'active','tier':1},
            'created_at':datetime.fromtimestamp(clock[0],timezone.utc).isoformat(),'updated_at':datetime.fromtimestamp(clock[0],timezone.utc).isoformat(),
            'rationale':f'模拟研究：用{params.get("n",10)}日动量观察{stock_name}的持续上涨，动量转弱时离场，检验趋势能否延续。',
        })
    seed_strategy('STR_aaaaaaaaaaaaaaaaaaaaaaaa','白酒动量候选','candidate','insufficient',
                  'momentum',{'n':10},'600519','贵州茅台')
    seed_strategy('STR_bbbbbbbbbbbbbbbbbbbbbbbb','银行动量跟踪','active','passed',
                  'momentum',{'n':3},'000001','平安银行')
    seed_strategy('STR_cccccccccccccccccccccccc','白酒动量评估','active','passed',
                  'momentum',{'n':5},'600519','贵州茅台')
    seed_strategy('STR_333333333333333333333333','银行中期动量','active','passed',
                  'momentum',{'n':20},'000001','平安银行')
    seed_strategy('STR_dddddddddddddddddddddddd','银行动量已停止','retired','passed',
                  'momentum',{'n':4},'000001','平安银行')
    seed_strategy('STR_222222222222222222222222','白酒动量手动停止','retired','passed',
                  'momentum',{'n':6},'600519','贵州茅台')
    seed_strategy('STR_eeeeeeeeeeeeeeeeeeeeeeee','银行短期动量','active','not_passed',
                  'momentum',{'n':8},'000001','平安银行')
    seed_strategy('STR_ffffffffffffffffffffffff','白酒动量升级','active','passed',
                  'momentum',{'n':7},'600519','贵州茅台')
    seed_strategy('STR_111111111111111111111111','白酒动量衍生','candidate','insufficient',
                  'momentum',{'n':12},'600519','贵州茅台')
    # Only seed state on a fresh isolated fixture; preserve browser test mutations on restart.
    fresh=not docs.get('strategy_ui_fixture','seeded')
    watch=docs.get('strategies','STR_eeeeeeeeeeeeeeeeeeeeeeee');
    if fresh:
        manual=docs.get('strategies','STR_222222222222222222222222');manual['evolve']['state']='active';docs.set('strategies',manual['id'],manual)
        watch['evolve']['state']='active';docs.set('strategies',watch['id'],watch)
        recovering=docs.get('strategies','STR_cccccccccccccccccccccccc');recovering['evolve'].update(state='watch',tier=2);docs.set('strategies',recovering['id'],recovering)
    upgraded=docs.get('strategies','STR_ffffffffffffffffffffffff');
    if fresh:
        upgraded['evolve'].update(tier=2,note='模拟净值达到升级线，继续跟踪后续表现。');docs.set('strategies',upgraded['id'],upgraded)
    child=docs.get('strategies','STR_111111111111111111111111');
    if fresh:
        child['mutated_from']='STR_ffffffffffffffffffffffff';docs.set('strategies',child['id'],child)
    today=datetime.fromtimestamp(clock[0],timezone.utc).date()
    days=[]
    cursor=today-timedelta(days=1)
    while len(days)<8:
        if cursor.weekday()<5:days.append(cursor.isoformat())
        cursor-=timedelta(days=1)
    days.reverse()
    ready_nav=[1,1.012,1.008,1.024,1.018,1.036,1.031,1.05]
    watch_nav=[1,1.008,.985,.97,.982,.955,.962,.94]
    upgraded_nav=[1,1.03,1.024,1.06,1.054,1.09,1.078,1.12]
    for index,day in enumerate(days):
        strategies_in_day={
            'STR_cccccccccccccccccccccccc':{'nav':ready_nav[index],'date':day},
            'STR_333333333333333333333333':{'nav':[1,1.005,.998,1.01,1.004,1.014,1.008,1.016][index],'date':day},
            'STR_eeeeeeeeeeeeeeeeeeeeeeee':{'nav':watch_nav[index],'date':day},
            'STR_ffffffffffffffffffffffff':{'nav':upgraded_nav[index],'date':day},
        }
        if index>=5:
            strategies_in_day['STR_bbbbbbbbbbbbbbbbbbbbbbbb']={'nav':[1,1.016,1.009][index-5],'date':day}
        if fresh:docs.set('shadow_equity',day,{'overall_nav':1.02,'strategies':strategies_in_day})
    docs.set('strategy_ui_fixture','seeded',True)
    if fresh:
        # Synthetic archived evaluations exercise paging beyond the 30 most recent runs.
        def past_evaluation(sid, number, actions):
            run_id=f'fixture-{sid}-{number}'
            at=clock[0]-(101-number)*3600
            result={'evolution':{'actions':actions,'applied':bool(actions),'preview_token':run_id}}
            if actions:result['evolution_auto_apply']={'applied':True}
            db=service.mandates.store._connect()
            db.execute('INSERT INTO strategy_runs VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
                       (run_id,docs.principal,sid,run_id,'evolve','completed',at,at,'fixture',json.dumps(result),None,None))
            db.execute('INSERT INTO strategy_run_subjects VALUES(?,?,?)',(run_id,docs.principal,sid))
        with service.mandates.store.transaction():
            past_evaluation(upgraded['id'],100,[
                {'type':'promote','sid':upgraded['id'],'from':'tier1','to':'tier2','fitness':{'nav':1.12}},
                {'type':'mutate','parent':upgraded['id'],'sid':child['id'],'name':child['name']}])
            many=docs.get('strategies','STR_333333333333333333333333')
            many['evolve'].update(tier=2)
            docs.set('strategies',many['id'],many)
            transitions={1:('promote','tier1','tier2',1.05),97:('demote','active','watch',.94),
                         100:('promote','watch','active',1.04)}
            for number in range(1,101):
                actions=[]
                if number in transitions:
                    kind,before,after,nav=transitions[number]
                    actions.append({'type':kind,'sid':many['id'],'from':before,'to':after,'fitness':{'nav':nav}})
                past_evaluation(many['id'],number,actions)
        watch_id='STR_eeeeeeeeeeeeeeeeeeeeeeee'
        assessment=strategies.prepare(config['principal'],'fixture',{'request_key':'fixture-watch-assessment','action':'evolve','payload':{'strategy_id':watch_id,'revision':docs.get('strategies',watch_id)['revision']}})
        assessed=strategies.commit(config['principal'],'fixture',{'preview_id':assessment['preview_id'],'request_key':assessment['request_key']})
        application=strategies.prepare(config['principal'],'fixture',{'request_key':'fixture-watch-application','action':'apply','payload':{'strategy_id':watch_id,'revision':docs.get('strategies',watch_id)['revision'],'preview_token':assessed['evolution']['preview_token']}})
        strategies.commit(config['principal'],'fixture',{'preview_id':application['preview_id'],'request_key':application['request_key']})
        preview=strategies.prepare(config['principal'],'fixture',{'request_key':'fixture-evolution','action':'evolve','payload':{'strategy_id':'STR_cccccccccccccccccccccccc','revision':1}})
        strategies.commit(config['principal'],'fixture',{'preview_id':preview['preview_id'],'request_key':preview['request_key']})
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
