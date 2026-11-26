"""Only injected into a fresh acceptance instance; all off-loopback sockets denied."""
import json, math, socket, sys, threading, time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from huohuo.server import Service, guard_parent_lifetime
bind_shutdown = guard_parent_lifetime()
from huohuo.research import snapshot
from huohuo.market.calendar import SOURCE_URL
import huohuo.research_partner.sources as sources

config=json.loads(Path(sys.argv[1]).read_text())
root=Path(config['database']).parent
control_file=root/'test-control.json'
def control():
    try:return json.loads(control_file.read_text())
    except FileNotFoundError:return {}
def record(kind,**data):
    with (root/'phase5-sidecar-proof.jsonl').open('a') as f:f.write(json.dumps(dict(kind=kind,**data))+'\n')
connect=socket.socket.connect
connect_ex=socket.socket.connect_ex
def guard(self,address):
    if isinstance(address,tuple) and address[0] not in ('127.0.0.1','::1','localhost'):
        record('blocked-network');raise RuntimeError('Controlled acceptance forbids external network')
    return connect(self,address)
def guard_ex(self,address):
    if isinstance(address,tuple) and address[0] not in ('127.0.0.1','::1','localhost'):
        record('blocked-network');raise RuntimeError('Controlled acceptance forbids external network')
    return connect_ex(self,address)
socket.socket.connect=guard;socket.socket.connect_ex=guard_ex
clock=lambda: time.time()+control().get('offset',0)
def fixture(scope):
    state=control()
    if state.get('source_fail'): raise RuntimeError('Synthetic source outage')
    if state.get('source_delay'):time.sleep(state['source_delay'])
    return snapshot(scope,lambda _:({'data':{'diff':[{'f12':scope['entity_id'].split(':')[-1],'f14':'合成阶段四样本','f2':state.get('price',12.1),'f18':10,'f124':int(clock())}]}},'https://example.invalid/phase4'))
class Transport:
    def send(self,permit):
        record('simulated-send',decision_id=permit['decision_id'],channel=permit['channel'],mode=control().get('delivery','accepted'))
        if control().get('delivery')=='unknown':raise RuntimeError('Synthetic uncertain receipt')
        return ('accepted','合成渠道受理；未对外发送')
def calendar():
    days=[(date.today()-timedelta(days=800)+timedelta(days=i)).isoformat() for i in range(1601)]
    return dict(source='synthetic:phase4',source_url=SOURCE_URL,observed_at=datetime.now(timezone.utc).isoformat(),coverage_start=days[0],coverage_end=days[-1],trading_days=days)
def history(code,start,end):
    record('synthetic-history',code=code)
    first=date.fromisoformat(start);last=date.fromisoformat(end);rows=[]
    for i in range((last-first).days+1):
        price=20+i*.015+4*math.sin(i/7)
        rows.append(dict(date=(first+timedelta(days=i)).isoformat(),open=price,high=price+1,low=price-1,close=price+.2,volume=100000+i))
    return dict(records=rows,source='synthetic:phase4',adjustment='qfq')
from huohuo.research_entities.toolbox.registry import HANDLERS
from huohuo.research_entities.toolbox.contracts import ToolResult
from test_industry_chain_fixtures import Source
import huohuo.server as server_module
from huohuo.research_entities.security_search import search
server_module.search_securities=lambda query:search(query,lambda:[{'code':'600519','name':'贵州茅台'},{'code':'000001','name':'平安银行'}])

def sample(call):
    return ToolResult(tool_id=call.tool_id,status='ok',source='明确合成阶段五资料',warnings=['仅验收'],data={'records':[
        {'code':'000001','name':'平安银行','price':12.3,'cost':None,'rate':.08,'date':'2026-11-25','note':'=1+1'},
        {'code':'600519','name':'贵州茅台','price':14,'cost':0,'rate':-.01,'date':'2026-11-25','note':'合成'}]})
HANDLERS['market_overview_lookup']=sample
with Service(config,researcher=fixture) as service:
    source=Source()
    def chain_source(url,**kwargs):
        if control().get('chain_fail'):raise RuntimeError('Synthetic source outage')
        return source(url,**kwargs)
    service.industry_chain.http_get=chain_source
    service.industry_chain.seed.http_get=chain_source
    service.transfer.resolve_name=lambda code:{'600519':'贵州茅台','000001':'平安银行'}.get(code,'')
    def market_provider(request):
        raise RuntimeError('Synthetic market unavailable; no external fetch')
    service.market.provider=market_provider
    service.repo.clock=clock;service.strategies.clock=clock
    service.calendar.loader=calendar;service.calendar.refresh(force=True)
    service.mandates.entities.directory=lambda:dict(status='ok',rows=[dict(code='600519',name='贵州茅台'),dict(code='600001',name='核心甲')],source=dict(provider='synthetic:phase4'))
    service.mandates.notifications.adapters={'wecom':Transport(),'serverchan':Transport(),'email':Transport()}
    service.strategies.history=history
    service.strategies.event_source=lambda securities:[dict(id='phase4-news-'+str(int(clock())//86400),source='synthetic:phase4',observed_at=clock(),title='合成阶段四策略事件',summary='明确合成来源，只验证候选暂存',securities=securities,evidence_ref='synthetic:phase4-news')]
    sources.DISCOVERY_INTERVAL['quote_snapshot']=1
    sources.quote_session=lambda now,calendar:True # Test source is always available; production calendar logic unchanged.
    discover=service.mandates.sources.discover
    def discover_fixture():
        value=discover(loader=fixture)
        if value.get('checked'):record('discovery',status=value.get('status'))
        return value
    service.mandates.sources.discover=discover_fixture
    bind_shutdown(service.shutdown)
    print('ready',flush=True);service.serve_forever(poll_interval=.1)
