"""直接市场查询复用实例数据能力与研究证据台账；不创建监控授权。"""
import json
from ..contracts import Invalid, canonical, text
from ..execution import Conflict, digest
from ..data_plane.evidence import SESSION_ACTIONS
from ..data_plane.session import finish, replay
from ..research_entities.research_scope import eligible


class MarketBridge:
    def __init__(self, repo, confirmations, market):
        self.repo, self.confirmations, self.market = repo, confirmations, market

    def run(self, principal, session, call_id, arguments):
        text(session, 'session', 200)
        text(call_id, 'call_id', 200)
        if not isinstance(arguments, dict) or set(arguments) - {
            'operation', 'confirmation_id', 'kind', 'limit', 'period', 'lookback', 'min_amount_yi', 'include_slow'}:
            raise Invalid('市场查询参数无效')
        operation = arguments.get('operation')
        if operation not in {'quotes', 'technical', 'news', 'brief', 'scan'}:
            raise Invalid('不支持的市场查询')
        request = {k: v for k, v in arguments.items() if k != 'confirmation_id'}
        cid = arguments.get('confirmation_id')
        # These operations read market-wide material that cannot be narrowed
        # by filtering one company's result after the provider call.
        if (operation in {'scan','brief'} or (operation=='news' and not cid)) and not (
                eligible('SSE') and eligible('SZSE')):
            raise Invalid('全市场查询超出本轮用户指定的市场范围')
        recheck = None
        if operation in {'quotes', 'technical', 'brief'} or cid:
            subject = self._entity(principal, session, cid)

            def recheck():
                item = self.confirmations.validate(principal, session, cid, subject)
                if not eligible(item.get('exchange')):
                    raise Invalid('该证券不在本轮用户指定的市场范围内')
                return item

            confirmed = recheck()
            entity = confirmed.get('execution_entity_id', confirmed['entity_id'])
            if not entity.startswith('SEC:CN:A:'):
                raise Invalid('市场查询需要已确认的沪深 A 股对象')
            code = entity.split(':')[-1]
            request['codes' if operation in {'quotes', 'brief'} else 'code'] = [code] if operation in {'quotes', 'brief'} else code
        gateway = getattr(self.market, 'gateway', None)
        key, fingerprint = digest([principal, session, call_id, 'query_market']), digest(arguments)
        with self.repo.session(True) as db:
            row = db.tools.call(key)
            if row:
                if row['fingerprint'] != fingerprint:
                    raise Conflict('同一调用不能改变查询范围')
                if recheck:
                    recheck()
                return replay(gateway,principal,session,key,row['result'],'query_market')
            if db.tools.count_session(principal, session, self.repo.clock()-60)[0] >= 20:
                raise Invalid('本会话每分钟最多 20 次资料查询')
            db.tools.create(
                identifier=key,
                principal=principal,
                session=session,
                call_id=call_id,
                tool_id='query_market',
                fingerprint=fingerprint,
                request=canonical(arguments),
                result=None,
                created_at=self.repo.clock(),
            )
        if gateway is not None:
            with gateway.execution(actions=SESSION_ACTIONS) as run:
                result = dict(self.market.query(request),evidence_id=key,monitoring_created=False)
                return finish(self.repo,gateway,run,principal,session,key,'query_market',result,
                              check_subjects=recheck)
        result = dict(self.market.query(request),evidence_id=key,monitoring_created=False)
        return finish(self.repo,None,None,principal,session,key,'query_market',result,check_subjects=recheck)

    def _entity(self, principal, session, cid):
        found = next((c for c in self.confirmations.current(principal, session) if c['confirmation_id'] == cid), None)
        if not found:
            raise Invalid('请先确认本次查询的证券对象')
        return found['entity_id']
