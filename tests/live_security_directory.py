"""Explicit opt-in. Real public sources, throwaway local service, no LLM or user profile."""
import argparse
from math import isfinite
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic

from huohuo.server import Service
from huohuo.research_entities.security_search import identity_context
from huohuo.research_entities.research_scope import research_scope

STOCKS = {'中国铀业':'001280', '睿智医药':'300149', '影石创新':'688775',
          '奥比中光':'688322', '长鑫科技':'688825'}


def check(service):
    gateway = service.data_plane_gateway
    catalog = gateway.registry.connections
    rights = {k:'allow' for k in ('query','local','model','evidence','session','compute','derived')}
    for cid in ('akshare','sina_tencent','baostock'):
        catalog.command('local', dict(action='update', connection_id=cid, request_id='sample-'+cid,
            expected_revision=catalog.get('local',cid).revision, scope={'rights':rights}))
    entities = service.mandates.entities
    started = monotonic()
    snapshot = entities.resolve('local','names','看看股票'+'、'.join(STOCKS)+'的股价',list(STOCKS))
    subjects = snapshot['discussion_subjects']
    print('按名称冷启动',round(monotonic()-started,2),'秒',len(subjects),'项', flush=True)
    if len(subjects) != len(STOCKS):
        raise RuntimeError('股票名单不完整')
    for subject,code in zip(subjects, STOCKS.values()):
        if not any(c['entity_id']=='SEC:CN:A:'+code for c in subject['candidates']):
            raise RuntimeError('名称匹配失败 '+code)
    for code in [*STOCKS.values(),'513180']:
        fund = code=='513180'
        eid = ('FUND:' if fund else 'SEC:CN:A:') + code
        query = ('查基金' if fund else '查股票') + code + '近一个月的日K线行情'
        snap = entities.resolve('local','prices',query,[code])
        subject, = snap['discussion_subjects']
        if [c['entity_id'] for c in subject['candidates']] != [eid]:
            raise RuntimeError('代码或品种不符 '+code)
        answer = entities.confirm('local','prices',snap['snapshot_id'],snap['version'],
                                  {subject['subject_id']:eid},'sample-'+code)
        receipt = next(c for c in answer['confirmations'] if c['entity_id']==eid)
        print(code,receipt['label'],'确认通过', flush=True)
        if code == '001280':
            # Synthetic facts only in this throwaway database. Never reuse a
            # confirmation from one chat to run tools in another.
            identity = {k:receipt[k] for k in ('entity_id','instrument_key','identity_version')}
            preview = service.investment.preview('local', {'command':'holding','payload':{
                'ticker':code,'name':receipt['label'],'quantity':100,'cost_price':1,
                'effective_at':'2026-01-01T00:00:00+08:00','reason':'本地验收','security':identity}})
            service.investment.commit('local',{'preview_id':preview['preview_id'],'request_key':'sample-save'})
            fresh = entities.resolve('local','next-chat',query,[code])
            choice, = fresh['discussion_subjects']
            if choice.get('confirmation') or [c['entity_id'] for c in choice['candidates']] != [eid]:
                raise RuntimeError('新对话没有正确复核持仓')
            evidence = fresh['entity_details'][eid]['source_evidence']
            print('跨对话持仓复核', [r['provider'] for r in evidence], flush=True)
        if code not in ('513180','001280','300149'):
            continue
        tool = 'fund_performance_lookup' if fund else 'quote_history'
        result = service.research_tools.run('local','prices','history-'+code,tool,
                                             {'confirmation_id':receipt['confirmation_id'],'days':30})
        data = result.get('data') or {}
        bars = data.get('records',[])
        print(tool,result['status'],result.get('source'),len(bars),'条', flush=True)
        if result['status'] != 'ok' or not bars or fund and data.get('price_type') != 'exchange_ohlcv':
            raise RuntimeError('未获得场内日线 '+code)
        for bar in bars:
            if not bar.get('date') or not all(isfinite(float(bar[k])) for k in ('open','high','low','close')):
                raise RuntimeError('日线字段缺失 '+code)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--public-sources',action='store_true',required=True)
    parser.parse_args()
    with TemporaryDirectory() as tmp:
        config = dict(host='127.0.0.1', port=0, principal='local',database=str(Path(tmp)/'sample.sqlite'))
        with Service(config) as service, research_scope('primary',catalog_only=True), \
                identity_context(service.data_plane_gateway,'local'):
            check(service)
