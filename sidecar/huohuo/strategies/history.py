"""复用研究工具的有界行情来源；只取已完成的日线，不读取旧实例。"""
import math
from datetime import date, datetime, timedelta, timezone
from ..research_entities.toolbox.context import ToolContext, ToolUnavailable, records_from_frame
from ..research_entities.adapters.storage_memory import InMemoryEntityRepository
from ..execution import digest

class History:
    def __init__(self):self.ctx=ToolContext(InMemoryEntityRepository(),timeout=12)
    def __call__(self,code,start,end):
        symbol=('sh' if code.startswith(('6','9')) else 'sz')+code
        try:
            frame=self.ctx.call_akshare('stock_zh_a_daily',symbol=symbol,start_date=start.replace('-',''),end_date=end.replace('-',''),adjust='qfq')
            source='akshare.stock_zh_a_daily'
        except ToolUnavailable:
            frame=self.ctx.call_akshare('stock_zh_a_hist',symbol=code,period='daily',start_date=start.replace('-',''),end_date=end.replace('-',''),adjust='qfq')
            source='akshare.stock_zh_a_hist'
        return {'records':records_from_frame(frame,limit=1100,latest_first=False),'source':source,'adjustment':'qfq'}
    def index(self,start,end):
        frame=self.ctx.call_akshare('index_zh_a_hist',symbol='000300',period='daily',start_date=start.replace('-',''),end_date=end.replace('-',''))
        return {'records':records_from_frame(frame,limit=1100,latest_first=False),'source':'akshare.index_zh_a_hist','adjustment':'none'}
    def intraday(self,code,start,end,timeframe):
        periods={'1m':'1','5m':'5','15m':'15','30m':'30','60m':'60'}
        if timeframe not in periods:raise ToolUnavailable('不支持的盘中 K 线周期')
        # 近期 45 个自然日直接走只返回近期数据的新浪，避免先等待不稳定的公开
        # BaoStock；更长历史才使用已实测可从 2020-01-02 读取的前复权线。
        recent=(datetime.now(timezone.utc).date()-timedelta(days=45)).isoformat()
        if timeframe=='30m' and '2020-01-02'<=start<recent:
            from ..market.baostock_minute import fetch as fetch_baostock
            try:
                rows=fetch_baostock(code,date.fromisoformat(start),date.fromisoformat(end),timeframe)
                if rows:
                    return {'records':rows,'source':'baostock:stock.zh.a.30m.qfq','adjustment':'qfq'}
            except Exception:
                # 新浪只适合近期短窗口；长期窗口失败时直接说明来源不可用，不让一个
                # 仅含近日数据的回退覆盖原始失败原因。未完成/非法记录仍由准入层拒绝。
                raise ToolUnavailable('30 分钟历史来源 BaoStock 本次不可用或超时；长期窗口未回退到仅近期的未复权来源，本次未计算策略结果') from None
        symbol=('sh' if code.startswith(('6','9')) else 'sz')+code
        frame=self.ctx.call_akshare('stock_zh_a_minute',symbol=symbol,period=periods[timeframe],adjust='',timeout=30)
        # 新浪公开分钟接口只返回近期且未复权数据；这里如实转交来源口径，由策略准入
        # 检查覆盖是否足够，不用日线聚合、前复权标记或旧缓存填补缺失的盘中历史。
        return {'records':records_from_frame(frame,limit=20000,latest_first=False),
                'source':'akshare.stock_zh_a_minute','adjustment':'none'}
    def constituents(self,index_code='970035',as_of=None):
        """读取官方历史调样并重建指定日期的光伏指数样本。"""
        from ..market.sector_membership import members_as_of
        return members_as_of(index_code,as_of,clock=lambda:self.ctx._now().timestamp())
    def universe(self,name,as_of=None):
        """通用板块解析：官方指数走历史调样，其他名称只声明当前概念快照。"""
        import re
        from datetime import datetime
        from zoneinfo import ZoneInfo
        from ..market.sector_membership import official_index_for,members_as_of,current_members
        from ..market.theme_snapshot import current_snapshot
        if not isinstance(name,str) or not 1<=len(name.strip())<=40:raise ToolUnavailable('板块名称无效')
        name=name.strip()
        if as_of is not None:
            if not isinstance(as_of,str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}',as_of):
                raise ToolUnavailable('板块日期须为 YYYY-MM-DD')
            try: datetime.strptime(as_of,'%Y-%m-%d')
            except ValueError: raise ToolUnavailable('板块日期无效') from None
        code=official_index_for(name)
        clock=lambda:self.ctx._now().timestamp()
        if code is not None:
            if as_of is None:
                result=current_members(code,clock=clock)
            else:
                result=members_as_of(code,as_of,clock=clock)
                result.update(canonical_name=result['index_name'],snapshot_kind='historical_adjustment_reconstruction',
                    historical_backtest=True,future_shadow=False,
                    notice='成分由国证官方历史调样区间重建；历史回测可使用该时点，后续影子应改用相应时点的快照。')
            return {'query':name,**result}
        today=self.ctx._now().astimezone(ZoneInfo('Asia/Shanghai')).date().isoformat()
        if as_of is not None and as_of!=today:
            raise ToolUnavailable(f'“{name}”没有已接入的历史成分来源；公开同花顺页面只有当前名单，未用当前名单回填 {as_of}')
        return current_snapshot(self.ctx,name,clock)
    def data_sources(self):
        from ..market.sector_membership import sources
        return {
            'intraday_30m':{
                'historical':{'provider':'BaoStock','adjustment':'qfq','verified_from':'2020-01-02',
                    'timeframe':'30m','bar_label':'区间结束时间（10:00 表示 09:30–10:00）',
                    'availability':'公开匿名服务，无可用性 SLA；失败或超窗时不出结果'},
                'recent_fallback':{'provider':'新浪（经 AkShare）','adjustment':'none',
                    'availability':'仅近期，仅作短窗口回退，不用于长期回测'},
            },
            'theme_current':{'source':'同花顺概念完整当前页','historical_backtest':False,
                'future_shadow':True,'notice':'只解析当前名单，不能回填历史日期；匹配歧义或分页不完整时拒绝。'},
            **sources(),
        }

def collect(provider,code,start,end,clock):
    response=provider(code,start,end)
    if not isinstance(response,dict) or not isinstance(response.get('records'),list):raise ToolUnavailable('历史行情返回格式无效')
    rows=response['records']
    if not rows:raise ToolUnavailable('所选期间没有可用的日线行情，请调整日期；本次未生成结果')
    if len(rows)>1100:raise ToolUnavailable('日线超过 1100 根，请缩短回测期间；本次未生成结果')
    aliases={'date':'日期','open':'开盘','high':'最高','low':'最低','close':'收盘','volume':'成交量'}
    clean={}
    for row in rows:
        try:
            day=str(row.get('date',row.get('日期')))[:10];date.fromisoformat(day)
            if not start<=day<=end:continue
            bar={'date':day}
            for key,alias in aliases.items():
                if key=='date':continue
                raw=row.get(key,row.get(alias))
                if type(raw) is bool:raise ValueError()
                bar[key]=float(raw)
                if not math.isfinite(bar[key]) or bar[key]<(0 if key=='volume' else 1e-12):raise ValueError()
            if bar['high']<max(bar['open'],bar['close'],bar['low']) or bar['low']>min(bar['open'],bar['close']):raise ValueError()
            if day in clean and clean[day]!=bar:raise ValueError()
            clean[day]=bar
        except (ValueError,TypeError,AttributeError):raise ToolUnavailable('历史行情存在缺失、重复冲突或非法 OHLCV，未计算收益') from None
    if not clean:raise ToolUnavailable('请求期间没有有效日线')
    records=[clean[d] for d in sorted(clean)]
    evidence={'code':code,'source':str(response.get('source') or 'unknown')[:100],
        'adjustment':response.get('adjustment'),'fetched_at':datetime.fromtimestamp(clock(),timezone.utc).isoformat(),
        'requested_window':[start,end],'actual_window':[records[0]['date'],records[-1]['date']],
        'bars':len(records),'sha256':digest(records),'records':records}
    return records,evidence
