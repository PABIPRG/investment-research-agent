"""Only injected into a fresh acceptance instance; all off-loopback sockets denied."""
import json, math, socket, sys, time
from contextlib import ExitStack
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from huohuo.notifications.configuration import FIELDS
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
from delivery_fixture import install as install_delivery
from source_fixtures import plugin_calendar, listed_directory
from test_industry_chain_fixtures import Source

with ExitStack() as stack, Service(config,researcher=fixture) as service:
    listed_directory(stack,extra=[('sh','600519','贵州茅台','GP-A'),('sh','600001','核心甲','GP-A')])
    install_delivery(service,stack,plugin=True)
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
    plugin_calendar(service,calendar,control)
    service.mandates.notifications.adapters={channel:Transport() for channel in FIELDS}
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
