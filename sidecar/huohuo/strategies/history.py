"""Single owner for exchange history, bounded whole-source adapters and quality checks."""
import math
from datetime import date, datetime, timezone, timedelta
from zoneinfo import ZoneInfo
from ..research_entities.toolbox.context import ToolContext, ToolUnavailable, records_from_frame
from ..research_entities.adapters.storage_memory import InMemoryEntityRepository
from ..execution import digest
from ..market.history_window import MAX_DAILY_ROWS, MINUTE_PERIODS, QFQ_FROM, QFQ_PERIODS, minute_adjustment


def completed_day(clock):
    now=datetime.fromtimestamp(clock(),ZoneInfo('Asia/Shanghai'))
    return (now.date() if now.hour>=16 else now.date()-timedelta(days=1)).isoformat()

def plane_rows(records):
    """数据平面记录 → collect() 所需格式：trade_date 补为 date，其余字段原样保留。"""
    rows=[]
    for row in records or ():
        if not isinstance(row,dict):continue
        item=dict(row)
        if item.get('date') is None and item.get('trade_date') is not None:item['date']=item['trade_date']
        rows.append(item)
    return rows


class History:
    def __init__(self,gateway=None,principal=None):
        self.ctx=ToolContext(InMemoryEntityRepository(),timeout=12)
        self.gateway=gateway
        self.principal=principal
    def __call__(self,instrument,start,end,*,requires_volume=False):
        if isinstance(instrument,str):
            # Explicit compatibility for old A-share definitions only, never ETF routing.
            from ..investment.instruments import instrument as format_instrument
            if format_instrument(instrument)['asset_type']!='stock':raise ToolUnavailable('旧代码入口仅用于A股；ETF需要完整证券身份')
            code=instrument; exchange=format_instrument(code)['exchange'];asset='stock'
        else:
            code=instrument['code'];exchange=instrument['identifiers']['exchange'];asset=instrument['attributes']['asset_type']
        symbol={'SSE':'sh','SZSE':'sz'}[exchange]+code
        if self.gateway is not None and self.principal:
            return self._data_plane(instrument,code,exchange,asset,symbol,start,end,requires_volume)
        failures=[]
        if asset=='fund':
            # No stock API or NAV fallback. Market ID is taken from trusted binding.
            try:
                params={'secid':('1' if exchange=='SSE' else '0')+'.'+code,'klt':101,'fqt':0,
                        'beg':start.replace('-',''),'end':end.replace('-',''),'lmt':MAX_DAILY_ROWS,
                        'fields1':'f1,f2,f3,f4,f5,f6','fields2':'f51,f52,f53,f54,f55,f56,f57'}
                raw=self.ctx.http_get('https://push2his.eastmoney.com/api/qt/stock/kline/get',params)
                data=raw.get('data') or {}
                if str(data.get('code'))!=code or data.get('market')!=(1 if exchange=='SSE' else 0):raise ToolUnavailable('场内历史来源身份不匹配')
                records=[]
                for line in data.get('klines',[]):
                    v=line.split(',');records.append(dict(zip(('date','open','close','high','low','volume','amount'),v)))
                if not records:raise ToolUnavailable('ETF场内历史为空')
                response={'records':records,'source':'eastmoney.kline','provider':'eastmoney',
                          'endpoint':'https://push2his.eastmoney.com/api/qt/stock/kline/get','source_symbol':params['secid'],
                          'adjustment':'none','raw_fields':list(records[0]),'raw_digest':digest(raw),'volume_unit':'unknown'}
            except ToolUnavailable as exc:
                failures.append(str(exc))
                frame=self.ctx.call_akshare('fund_etf_hist_sina',symbol=symbol)
                all_rows=records_from_frame(frame,latest_first=False)
                # This API only returns a single symbol's history; filter explicitly before quality gate.
                records=[r for r in all_rows if start<=str(r.get('date'))[:10]<=end]
                response={'records':records,'source':'akshare.fund_etf_hist_sina','provider':'sina',
                          'endpoint':'https://finance.sina.com.cn/realstock/company/'+symbol+'/hisdata_klc2/klc_kl.js',
                          'source_symbol':symbol,'adjustment':'none','raw_fields':list(records[0]) if records else [],
                          'raw_digest':digest(records),'volume_unit':'unknown',
                          'volume_note':'新浪文档单位与样例/成交额比值不一致，保留原值，不乘100；放量规则不可用'}
        elif asset=='stock':
            try:
                frame=self.ctx.call_akshare('stock_zh_a_daily',symbol=symbol,start_date=start.replace('-',''),end_date=end.replace('-',''),adjust='qfq')
                source='akshare.stock_zh_a_daily'
            except ToolUnavailable as exc:
                failures.append(str(exc))
                frame=self.ctx.call_akshare('stock_zh_a_hist',symbol=code,period='daily',start_date=start.replace('-',''),end_date=end.replace('-',''),adjust='qfq')
                source='akshare.stock_zh_a_hist'
            records=records_from_frame(frame,latest_first=False)
            response={'records':records,'source':source,'provider':source,'endpoint':source,'source_symbol':symbol,
                      'adjustment':'qfq','raw_fields':list(records[0]) if records else [],'raw_digest':digest(records),
                      'volume_unit':'unknown','volume_note':'当前适配尚未核实该端点量单位'}
        else:raise ToolUnavailable('指数及非股票ETF不能使用证券策略历史')
        response.update(instrument_key=exchange+':'+code,entity_id=instrument.get('entity_id') if isinstance(instrument,dict) else None,
                        price_type='exchange_ohlcv',frequency='daily',currency='CNY',timezone='Asia/Shanghai',calendar=exchange,
                        data_contract_version='exchange-daily-v2',normalization_version='ohlcv-native-v2',
                        data_mode='real',source_failures=failures,volume_verified=False)
        # Reuse the calendar owner; fallback is visible and never called a full trading calendar.
        from ..research_entities.toolbox.trading_calendar import calendar_for
        cal=calendar_for(self.ctx)
        covered=bool(cal.min_date and cal.min_date<=date.fromisoformat(start) and cal.max_date>=date.fromisoformat(end))
        response['calendar_status']='verified' if covered and not cal.degraded else 'unknown'
        response['expected_sessions']=sorted(d.isoformat() for d in cal.dates if start<=d.isoformat()<=end) if covered else None
        return response
    def _data_plane(self,instrument,code,exchange,asset,symbol,start,end,requires_volume):
        """统一数据平面路径：口径显式声明，失败转 ToolUnavailable，绝不折叠为静默空列表。"""
        from ..data_plane import DataPlaneError,DataRequest,ProviderUnavailableError
        from ..research_entities.toolbox.trading_calendar import CalendarUnavailable,calendar_for
        if asset not in ('stock','fund'):raise ToolUnavailable('指数及非股票ETF不能使用证券策略历史')
        # Runtime windows must be complete. The calendar carries its own source reference.
        calendar_status='unknown';expected_sessions=None
        from ..data_plane import DataGateway
        managed = isinstance(self.gateway,DataGateway)
        if managed:
            expected_sessions = self._sessions(start,end)
            calendar_status = "verified"
        else:
            try:
                cal=calendar_for(self.ctx)
                covered=bool(cal.min_date and cal.min_date<=date.fromisoformat(start) and cal.max_date>=date.fromisoformat(end))
            except (CalendarUnavailable,ValueError):
                cal=None;covered=False
            if covered:
                expected_sessions=sorted(item.isoformat() for item in cal.dates if start<=item.isoformat()<=end)
                calendar_status='verified' if not cal.degraded else 'unknown'
        req=DataRequest(capability='daily_ohlcv',symbol=code,
                        asset_class=('a_share' if asset=='stock' else 'etf'),
                        start_date=start,end_date=end,
                        adjustment=('qfq' if asset=='stock' else 'none'),
                        requires_volume_verified=bool(requires_volume),
                        principal=self.principal,strict_window=managed,
                        actions=("query","local","backtest","compute"),
                        params=({'expected_sessions':expected_sessions} if expected_sessions else {}))
        try:
            res=self.gateway.fetch(req)
        except (DataPlaneError,ProviderUnavailableError) as exc:
            raise ToolUnavailable(str(exc)) from exc
        records=plane_rows(res.records)
        return {'records':records,'source':f'data_plane.{res.provider_id}','provider':res.provider_id,
                'endpoint':f'data_plane://{res.provider_id}/daily_ohlcv','source_symbol':res.symbol or symbol,
                'adjustment':res.adjustment or ('qfq' if asset=='stock' else 'none'),
                'raw_fields':list(records[0]) if records else [],'raw_digest':digest(records),
                'volume_verified':bool(res.volume_verified),'volume_unit':res.volume_unit or 'unknown',
                'volume_unit_evidence':res.volume_unit_evidence,'cache_hit':bool(res.cache_hit),
                'source_failures':list(res.warnings),
                'instrument_key':exchange+':'+code,
                'entity_id':instrument.get('entity_id') if isinstance(instrument,dict) else None,
                'price_type':'exchange_ohlcv','frequency':'daily','currency':'CNY','timezone':'Asia/Shanghai',
                'calendar':exchange,'data_contract_version':'exchange-daily-v2',
                'normalization_version':'ohlcv-native-v2','data_mode':'real',
                'calendar_status':calendar_status,'expected_sessions':expected_sessions}
    def _sessions(self,start,end):
        from ..data_plane import DataRequest,ProviderUnavailableError
        try:
            response=self.gateway.fetch(DataRequest("trading_calendar",principal=self.principal,
                                                     actions=("query","local","compute","backtest")))
            days=sorted({date.fromisoformat(r["trade_date"]).isoformat() for r in response.records})
            if (not days or start<days[0] or end>days[-1] or
                    not (selected:=[d for d in days if start<=d<=end])):
                raise ValueError()
            return selected
        except (ValueError,TypeError,KeyError,ProviderUnavailableError):
            raise ToolUnavailable("交易日历不完整或回测范围待确认，未缩短区间") from None

    def index(self,start,end):
        if self.gateway is not None and self.principal:
            from ..data_plane import DataPlaneError,DataRequest,ProviderUnavailableError
            from ..data_plane import DataGateway
            managed=isinstance(self.gateway,DataGateway)
            req=DataRequest(capability='index_daily',symbol='000300',asset_class='index',
                            actions=("query","local","backtest","compute"),strict_window=managed,
                            expected_sessions=tuple(self._sessions(start,end)) if managed else None,
                            start_date=start,end_date=end,adjustment='none',principal=self.principal)
            try:
                res=self.gateway.fetch(req)
            except (DataPlaneError,ProviderUnavailableError) as exc:
                raise ToolUnavailable(str(exc)) from exc
            return {'records':plane_rows(res.records),'source':f'data_plane.{res.provider_id}',
                    'provider':res.provider_id,'adjustment':'none','cache_hit':bool(res.cache_hit)}
        frame=self.ctx.call_akshare('index_zh_a_hist',symbol='000300',period='daily',start_date=start.replace('-',''),end_date=end.replace('-',''))
        return {'records':records_from_frame(frame,latest_first=False),'source':'akshare.index_zh_a_hist','adjustment':'none'}
    def intraday(self,code,start,end,timeframe):
        if timeframe not in MINUTE_PERIODS:raise ToolUnavailable('不支持的盘中 K 线周期')
        if self.gateway is not None:
            from .data import intraday_response
            return intraday_response(self,code,start,end,timeframe)
        # 近期45个自然日直接走快速近期源；更长历史才调用可能限频的 BaoStock。
        age = (datetime.now(timezone.utc).date() - date.fromisoformat(start)).days
        if start >= QFQ_FROM and minute_adjustment(timeframe, age) == "qfq":
            from ..market.baostock_minute import fetch as fetch_baostock
            try:
                rows=fetch_baostock(code,date.fromisoformat(start),date.fromisoformat(end),timeframe)
                if rows:return {'records':rows,'source':f'baostock:stock.zh.a.{timeframe}.qfq','adjustment':'qfq'}
                raise ValueError('empty minute response')
            except Exception:
                raise ToolUnavailable(f'{MINUTE_PERIODS[timeframe]} 分钟历史来源 BaoStock 本次不可用或超时，长期窗口未回退到仅近期的未复权来源，本次未计算策略结果') from None
        symbol=('sh' if code.startswith(('6','9')) else 'sz')+code
        frame=self.ctx.call_akshare('stock_zh_a_minute',symbol=symbol,period=MINUTE_PERIODS[timeframe],adjust='',timeout=30)
        return {'records':records_from_frame(frame,limit=20000,latest_first=False),
                'source':'akshare.stock_zh_a_minute','adjustment':'none'}
    def _members(self,upstream,params):
        from ..contracts import Invalid
        from ..data_plane import DataPlaneError,DataRequest,ProviderUnavailableError
        day=params.get("as_of")
        try:
            response=self.gateway.fetch(DataRequest("sector_membership",principal=self.principal,
                actions=("query","local","compute"), upstream=upstream,
                start_date=day,end_date=day,params=params))
        except ProviderUnavailableError as exc:
            if exc.code in ("SCOPE_UNKNOWN","SCOPE_DENIED","SCOPE_EXPIRED","SCOPE_NOT_STARTED",
                            "RECIPIENT_DENIED","FIELDS_DENIED","SOURCE_DISABLED","UPSTREAM_DISABLED"):
                raise Invalid("板块成分的使用范围未允许读取；请在资料源中核对板块成分的来源，"
                              "对话查询需先允许使用该资料源，保存为策略名单还需允许保存明细与计算结果") from None
            raise Invalid("板块成分暂不可用，请在资料源中核对板块成分的来源和使用范围，或稍后重试") from None
        except DataPlaneError:
            raise Invalid("板块成分暂不可用，请在资料源中核对板块成分的来源和使用范围，或稍后重试") from None
        if not response.records or not response.raw_meta.get("as_of"):
            raise Invalid("板块成分缺少完整名单或时点")
        return {**response.raw_meta,"members":response.records}

    def constituents(self,index_code='970035',as_of=None):
        if self.gateway is not None:
            return self._members("cnindex",dict(index_code=index_code,as_of=as_of))
        from ..market.sector_membership import members_as_of
        return members_as_of(index_code,as_of,clock=lambda:self.ctx._now().timestamp())
    def universe(self,name,as_of=None):
        """通用板块解析：官方指数走历史调样，其他名称只声明当前快照。"""
        import re
        from datetime import datetime
        from zoneinfo import ZoneInfo
        from ..market.sector_membership import official_index_for,members_as_of,current_members
        from ..market.theme_snapshot import current_snapshot
        if not isinstance(name,str) or not 1<=len(name.strip())<=40:raise ToolUnavailable('板块名称无效')
        name=name.strip()
        if as_of is not None:
            if not isinstance(as_of,str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}',as_of):raise ToolUnavailable('板块日期须为 YYYY-MM-DD')
            try: datetime.strptime(as_of,'%Y-%m-%d')
            except ValueError: raise ToolUnavailable('板块日期无效') from None
        code=official_index_for(name);clock=lambda:self.ctx._now().timestamp()
        if code is not None:
            if self.gateway is not None:result=self._members("cnindex",dict(name=name,index_code=code,as_of=as_of))
            elif as_of is None:result=current_members(code,clock=clock)
            else:result=members_as_of(code,as_of,clock=clock)
            if as_of is not None:
                result.update(canonical_name=result['index_name'],snapshot_kind='historical_adjustment_reconstruction',
                    historical_backtest=True,future_shadow=False,
                    notice='成分由国证官方历史调样区间重建；历史回测可使用该时点，后续影子应改用相应时点的快照。')
            return {'query':name,**result}
        today=self.ctx._now().astimezone(ZoneInfo('Asia/Shanghai')).date().isoformat()
        if as_of is not None and as_of!=today:
            raise ToolUnavailable(f'“{name}”没有已接入的历史成分来源；公开同花顺页面只有当前名单，未用当前名单回填 {as_of}')
        if self.gateway is not None:
            return self._members("ths",dict(name=name,as_of=as_of))
        return current_snapshot(self.ctx,name,clock)
    def data_sources(self):
        from ..market.sector_membership import sources
        minutes = {f'intraday_{period}':{
                    'historical':{'provider':'BaoStock','adjustment':'qfq','verified_from':QFQ_FROM,
                        'timeframe':period,'bar_label':'区间结束时间',
                        'availability':'公开匿名服务，无可用性 SLA；失败或超窗时不出结果'},
                    'recent_fallback':{'provider':'新浪（经 AkShare）','adjustment':'none',
                        'availability':'仅适用于近期短窗口，不用于长期回测'}} for period in QFQ_PERIODS}
        return {**minutes,
                'theme_current':{'source':'同花顺概念完整当前页','historical_backtest':False,'future_shadow':True,
                    'notice':'只解析当前名单，不能回填历史日期；匹配歧义或分页不完整时拒绝。'},**sources()}


def collect(provider,instrument,start,end,clock,*,requires_volume=False):
    if isinstance(provider,History):
        response=provider(instrument,start,end,requires_volume=requires_volume)
    else:
        response=provider(instrument,start,end)
    if not isinstance(response,dict) or not isinstance(response.get('records'),list):raise ToolUnavailable('历史行情返回格式无效')
    strict=isinstance(instrument,dict)
    if strict:
        expected={'instrument_key':instrument['instrument_key'],'price_type':'exchange_ohlcv','currency':'CNY',
                  'frequency':'daily','timezone':'Asia/Shanghai','calendar':instrument['identifiers']['exchange']}
        if any(response.get(k)!=v for k,v in expected.items()):raise ToolUnavailable('历史行情身份、场内类型、币种或日历口径不匹配')
        if response.get('adjustment') not in ('none','qfq','hfq'):raise ToolUnavailable('历史行情复权口径未知')
        if not all(response.get(k) for k in ('provider','endpoint','source_symbol','normalization_version','data_mode')):raise ToolUnavailable('历史行情来源元数据不完整')
        if response['data_mode'] not in ('real','controlled'):raise ToolUnavailable('历史行情真实/受控标记无效')
    if requires_volume and (not response.get('volume_verified') or response.get('volume_unit') in (None,'unknown')
                            or not response.get('volume_unit_evidence')):raise ToolUnavailable('成交量单位未经核验，不能运行放量突破；未猜测单位或乘100')
    rows=response['records']
    if not rows:raise ToolUnavailable('所选期间没有可用的日线行情，请调整日期；本次未生成结果')
    if len(rows)>MAX_DAILY_ROWS:raise ToolUnavailable('日线超过 7 年窗口的条数上限，未生成结果')
    aliases={'open':'开盘','high':'最高','low':'最低','close':'收盘','volume':'成交量'}
    clean={};previous=None;duplicates=0;cutoff=completed_day(clock)
    for row in rows:
        try:
            day=str(row.get('date',row.get('日期')))[:10];date.fromisoformat(day)
            if not start<=day<=end:
                if strict:raise ValueError()
                continue
            if strict and (day>cutoff or (previous and day<previous)):raise ValueError()
            previous=day;bar={'date':day}
            for key,alias in aliases.items():
                raw=row.get(key,row.get(alias))
                if type(raw) is bool:raise ValueError()
                bar[key]=float(raw)
                if not math.isfinite(bar[key]) or bar[key]<(0 if key=='volume' else 1e-12):raise ValueError()
            if bar['high']<max(bar['open'],bar['close'],bar['low']) or bar['low']>min(bar['open'],bar['close']):raise ValueError()
            if day in clean:
                if clean[day]!=bar:raise ValueError()
                duplicates+=1
            clean[day]=bar
        except (ValueError,TypeError,AttributeError):raise ToolUnavailable('历史行情存在缺失、乱序、窗口外/未完成日、重复冲突或非法OHLCV，未计算收益') from None
    if not clean:raise ToolUnavailable('请求期间没有有效日线')
    records=[clean[d] for d in sorted(clean)]
    expected=response.get('expected_sessions')
    if strict and expected is not None and set(clean)-set(expected):raise ToolUnavailable('行情含上市地非交易日日线')
    missing=sorted(set(expected)-set(clean)) if expected is not None else []
    stamp=datetime.fromtimestamp(clock(),timezone.utc).isoformat()
    evidence={k:v for k,v in response.items() if k not in ('records','expected_sessions')}
    evidence.update(code=instrument['code'] if strict else instrument,
        source=str(response.get('source') or 'unknown')[:100],fetched_at=stamp,
        adjustment_as_of=stamp if response.get('adjustment') in ('qfq','hfq') else None,
        requested_window=[start,end],actual_window=[records[0]['date'],records[-1]['date']],
        complete_through=records[-1]['date'],bars=len(records),sha256=digest(records),records=records,
        raw_volume_unit=response.get('volume_unit','unknown'),volume_normalization='identity; no multiplication',
        identical_duplicates=duplicates,gaps={'status':'partial' if missing else 'complete' if expected is not None else 'unknown',
            'missing_sessions':missing,'note':'缺口可能为停牌/缺数据；不填值，不混合来源；未知日历不宣称完整'},
        exposure_note='上市地日历用于场内价格；基础资产休市与净值滞后不以本日历推定')
    if not strict:evidence['data_contract_version']='legacy-code-only-a-share'
    return records,evidence
