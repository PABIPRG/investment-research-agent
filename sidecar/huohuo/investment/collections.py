"""只读集合端口：不创建委托、不写投资事实、读取失败绝不当成空集合。"""
from ..contracts import Invalid
from .instruments import identity

class CollectionProvider:
    def __init__(self,investment,principal):self.investment,self.principal=investment,principal
    def read_snapshot(self,collection_type,version=None):
        if collection_type not in ('holdings','watchlist'):raise Invalid('集合仅支持持仓或自选')
        facts=self.investment.read(self.principal) if version is None else self.investment.snapshot(self.principal,version)
        return self._snapshot(collection_type, facts)

    @staticmethod
    def _snapshot(collection_type, facts):
        rows=facts[collection_type]
        return {'collection':collection_type,'fact_version':facts['version'],'status':'not_recorded' if facts[collection_type+'_status']=='not_recorded' else 'ready' if rows else 'empty',
                'members':[{'entity_id':x['entity_id'], 'instrument_key':x.get('instrument_key'), 'identity_status':x.get('identity_status'),'name':x.get('name') or x['ticker']} for x in rows]}

    def get_collection(self,collection_type):
        """兼容 research_entities.ports.CollectionProvider；未知与读取异常不伪装空。"""
        from ..research_entities.models import EntityCollection
        from ..execution import digest
        key={'USER_PORTFOLIO':'holdings','USER_WATCHLIST':'watchlist'}.get(collection_type,collection_type)
        if key not in ('holdings','watchlist'):raise Invalid('集合仅支持持仓或自选')
        facts=self.investment.read(self.principal)
        snap=self._snapshot(key,facts)
        if snap['status']=='not_recorded':return None
        members=[x['entity_id'] for x in snap['members']]
        definition={'fact_version':snap['fact_version']}
        if key=='holdings':
            # Absence alone is not proof of a closed position. Only count a
            # recorded zero or an effective trade that affected the ledger.
            recorded={c['ticker'] for c in facts.get('corrections',[]) if c.get('ticker') and c.get('after') is None}
            recorded.update(t.get('position_ticker', t['ticker']) for t in facts.get('trades',[]) if t.get('ticker')
                            and t.get('affects_holdings',True) and (not t.get('voided') or t.get('accounting_values')))
            known = {x.get('position_ticker', x['ticker']):x['entity_id'] for x in facts.get('trades',[]) + facts['holdings']}
            definition['closed_ids']=sorted({known.get(code) or ('SEC:CN:A:'+code if code.startswith('92') else identity(code))
                                             for code in recorded}-set(members))
        return EntityCollection(collection_id='investment:'+digest([self.principal,key]),collection_type=collection_type,
                                source='investment',member_entity_ids=members,filter_definition=definition,
                                authorization_status='authorized')
