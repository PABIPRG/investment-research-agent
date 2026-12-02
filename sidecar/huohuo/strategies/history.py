"""Single owner for exchange history, bounded whole-source adapters and quality checks."""
import math
from datetime import date, datetime, timezone, timedelta
from zoneinfo import ZoneInfo
from ..research_entities.toolbox.context import ToolContext, ToolUnavailable, records_from_frame
from ..research_entities.adapters.storage_memory import InMemoryEntityRepository
from ..execution import digest


def completed_day(clock):
    now=datetime.fromtimestamp(clock(),ZoneInfo('Asia/Shanghai'))
    return (now.date() if now.hour>=16 else now.date()-timedelta(days=1)).isoformat()

class History:
    def __init__(self):self.ctx=ToolContext(InMemoryEntityRepository(),timeout=12)
    def __call__(self,instrument,start,end):
        if isinstance(instrument,str):
            # Explicit compatibility for old A-share definitions only, never ETF routing.
            from ..investment.instruments import instrument as format_instrument
            if format_instrument(instrument)['asset_type']!='stock':raise ToolUnavailable('旧代码入口仅用于A股；ETF需要完整证券身份')
            code=instrument; exchange=format_instrument(code)['exchange'];asset='stock'
        else:
            code=instrument['code'];exchange=instrument['identifiers']['exchange'];asset=instrument['attributes']['asset_type']
        symbol={'SSE':'sh','SZSE':'sz'}[exchange]+code
        failures=[]
        if asset=='fund':
            # No stock API or NAV fallback. Market ID is taken from trusted binding.
            try:
                params={'secid':('1' if exchange=='SSE' else '0')+'.'+code,'klt':101,'fqt':0,
                        'beg':start.replace('-',''),'end':end.replace('-',''),'lmt':1100,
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
    def index(self,start,end):
        frame=self.ctx.call_akshare('index_zh_a_hist',symbol='000300',period='daily',start_date=start.replace('-',''),end_date=end.replace('-',''))
        return {'records':records_from_frame(frame,latest_first=False),'source':'akshare.index_zh_a_hist','adjustment':'none'}


def collect(provider,instrument,start,end,clock,*,requires_volume=False):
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
    if len(rows)>1100:raise ToolUnavailable('日线超过 1100 根，请缩短回测期间；本次未生成结果')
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
