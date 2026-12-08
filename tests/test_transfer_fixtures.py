import json
import tempfile
from pathlib import Path
from huohuo.contracts import canonical
from huohuo.execution import Repository,digest
from huohuo.mandates import Mandates
from huohuo.transfer import TransferService


def snapshot(version=4):
    collections={
        'holdings':{'holdings':{'default':[{'ticker':'600519','quantity':10,'cost_price':100,'position_time':'2025-01-01T09:30:00+08:00'}]},
                    'trades':{'entries':[{'ticker':'600519','name':'贵州茅台','side':'buy','price':100,'quantity':10,'amount':1000,'traded_at':'2025-01-01T09:30','trade_id':'one','source':'broker','account_mode':'real','occurred':1}]}},
        'watchlist':{'watchlist':{'default':['000001']}},
        'strategies':{'strategies':{'old-strategy':{'name':'双均线观察','kind':'ma_cross','params':{'fast':5,'slow':20},'symbols':['600519'],'direction':'利好','status':'active','backtest':{'return':500}}},'strategy_backtests':{'old-run':{'status':'completed','return':500}}},
        'research':{'reports':{'report-1':{'title':'旧合成报告','content':'保留的历史内容','api_key':'synthetic-only-not-a-credential'}},'research_chat_contexts':{'chat-1':{'title':'旧讨论','messages':['合成回放']}}},
        'preferences':{'preferences':{'secret':{'api_key':'synthetic-only-not-a-credential'}}},
    }
    if version==1: collections['holdings'].pop('trades')
    return {'backend':'trading-core','schemaVersion':version,'categories':{key:{'collections':value,'count':len(value)} for key,value in collections.items()},'revision':digest(collections)}


def complete_strategy_snapshot():
    value=snapshot()
    strategies={
        'old-parent':{
            'name':'半导体趋势母策略','kind':'ma_cross','params':{'fast':5,'slow':20},
            'symbols':['600519'],'direction':'利好','status':'active',
            'verification_status':'passed','revision':3,
            'backtest':{'out_of_sample':{'portfolio_return_pct':8.5},'reason':'样本外达标'},
            'execution_policy':{
                'paper_trade':True,'signal_notifications':True,
                'evolution_notifications':True,'auto_apply_evolution':True,
            },
            'evolve':{'state':'active','tier':2},
        },
        'old-child':{
            'name':'半导体趋势母策略 · 变体1','kind':'ma_cross','params':{'fast':6,'slow':24},
            'symbols':['600519'],'direction':'利好','status':'candidate',
            'verification_status':'insufficient','revision':1,'mutated_from':'old-parent',
            'generation':2,'backtest':{},'execution_policy':{
                'paper_trade':True,'signal_notifications':False,
                'evolution_notifications':True,'auto_apply_evolution':True,
            },'evolve':{'state':'active','tier':1},
        },
    }
    equity={}
    for index,nav in enumerate((1.01,1.02,1.03,1.04,1.05),1):
        equity[f'2025-01-0{index}']={
            'overall_nav':nav,
            'strategies':{'old-parent':{'nav':nav,'initial_capital':100000,'equity':100000*nav}},
        }
    value['categories']['strategies']['collections'].update({
        'strategies':strategies,
        'strategy_backtests':{'old-backtest':{'return':850,'status':'completed'}},
        'shadow_equity':equity,
        'shadows':{
            'meta:old-parent':{'track_from':'2025-01-01','initial_capital':100000},
            'pos:old-parent:600519':{
                'qty':100,'avg_cost':90,'entry_date':'2025-01-02','last_close':105,
                'cash':0,'equity':10500,'signal_intent':1,
                'transactions':[{
                    'side':'buy','signal_date':'2025-01-01','trade_date':'2025-01-02',
                    'price':90,'quantity':100,'before_quantity':0,'after_quantity':100,
                    'realized_pnl':None,
                }],
            },
            'trades:old-parent':[],
        },
        'evolution_previews':{
            'old-preview':{
                'preview_status':'applied','applied_at':'2025-01-05T17:00:00+08:00',
                'actions':[{
                    'type':'mutate','parent':'old-parent','sid':'old-child',
                    'name':'半导体趋势母策略 · 变体1','reason':'五日影子净值为正，生成参数衍生候选。',
                }],
            },
        },
        'gene_archive':{'old-parent':{'sid':'old-parent','name':'半导体趋势母策略'}},
        'events_ledger':{'old-event':{'strategy_id':'old-parent','action':'evolve'}},
    })
    value['categories']['strategies']['count']=len(value['categories']['strategies']['collections'])
    value['revision']=digest({key:item['collections'] for key,item in value['categories'].items()})
    return value


def package(snapshot_value=None,mandates=None):
    payload=snapshot_value or snapshot();domains={}
    domains['trading-core']={'schemaVersion':str(payload['schemaVersion']),'consistencyVersion':payload['revision'],'counts':{},'checksum':{'algorithm':'sha256','value':digest(payload)},'payload':payload}
    if mandates is not None:
        mp={'format':'research-partner-data-package','format_version':1,'domain':'research-partner','schema_version':'1.0','mandates':mandates,'integrity':{'algorithm':'sha256','value':digest(mandates)}}
        domains['research-partner']={'schemaVersion':'1.0','checksum':{'algorithm':'sha256','value':digest(mp)},'payload':mp}
    body={'format':'pa-product-data-package','formatVersion':1,'createdAt':'2025-01-02T00:00:00Z','exportScope':{'domains':list(domains),'attachments':[]},'domains':domains,'missing':[],'complete':True,'attachments':[]}
    return {**body,'integrity':{'algorithm':'sha256','value':digest(body)}}


def mandate_entry():
    mid='MND_'+'1'*32;at='2025-01-02T00:00:00+00:00'
    return {'mandate':{'mandate_id':mid,'principal_id':'old-owner','instance_id':'old-instance','status':'tracking','current_revision':1,'source_session_id':'old-chat','created_at':at,'updated_at':at},
        'revisions':[{'revision':{'mandate_id':mid,'revision':1,'goal':'旧委托关注财报','scope':{'entity_id':'SEC:CN:A:600519','exchange':'SSE','operation':'quote_snapshot'},'triggers':[],'contact_policy':{'channels':['wecom'],'authorized':True},'basis':{},'created_by':'old-owner','created_at':at},'subjects':[],'requirements':[],'dependencies':[]}],
        'schedules':[{'schedule_id':'SCH_'+'2'*32,'mandate_id':mid,'revision':1,'mode':'due_reminder','cron':'0 12 * * *','timezone':'Asia/Shanghai','next_due_at':at,'enabled':True,'created_at':at,'updated_at':at}]}


class Fixture:
    def __init__(self,directory):
        from huohuo.research_entities.security_search import reset_cache,search
        reset_cache()
        for code,name in (('600519','贵州茅台'),('000001','平安银行')):
            search(code,loader=lambda: [
                {'code':'600519','name':'贵州茅台'},
                {'code':'000001','name':'平安银行'},
            ])
        self.repo=Repository(Path(directory)/'db.sqlite')
        self.core=Mandates(self.repo,'new-instance')
        self.store=self.core.store
        self.clock=1800000000
        self.service=TransferService(self.store,'new-instance',clock=lambda:self.clock,name_resolver=lambda code:{'600519':'贵州茅台','000001':'平安银行'}.get(code,''))
        self.n=0
    def upload(self,value=None):
        self.n+=1
        return self.service.upload('owner','chat',{'request_key':f'upload-{self.n}','filename':'旧数据.json','content':json.dumps(value or snapshot(),ensure_ascii=False)})
    def preview(self,upload,selected=None,rules=None):
        self.n+=1
        return self.service.prepare('owner','chat',{'request_key':f'preview-{self.n}','upload_id':upload['upload_id'],'selected':selected or [x['id'] for x in upload['categories']],'rules':rules or {}})
    def commit(self,preview,owner='owner',session='chat'):
        return self.service.commit(owner,session,{key:preview[key] for key in ('preview_id','request_key')})
