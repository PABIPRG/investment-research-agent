"""聊天工具桥：确认身份由程序绑定，采集在事务外执行，证据按会话持久化。"""
import json
import threading
import time
from urllib.parse import urlsplit
from .adapters.storage_memory import InMemoryEntityRepository
from .models import EntityInstance
from .resolution import DirectoryRepository
from .security_search import search as search_securities
from .security_identity import check_listing
from .research_scope import eligible, turn_scope
from .registry.tools import TOOL_REGISTRY
from .registry.entity_types import get_entity_type
from .tool_contracts import validate_args
from .toolbox.context import ToolContext, ToolUnavailable
from .toolbox.contracts import ToolRequest
from .toolbox.executor import ToolExecutor
from .toolbox.cache import TTLCache
from ..contracts import Invalid, canonical, text
from ..execution import Conflict, digest
from ..data_plane.evidence import SESSION_ACTIONS
from ..data_plane.session import finish, replay


class IsolatedToolContext(ToolContext):
    """不继承旧应用服务地址，也不自动操作监控或读取旧账户。"""
    def __init__(self, repository):
        super().__init__(repository, industry_chain_url='http://127.0.0.1:1',
                         market_watch_url='http://127.0.0.1:1', evolution_url='http://127.0.0.1:1')
    def http_get(self, url, params=None):
        parsed = urlsplit(url)
        local = getattr(self, 'industry_chain_query', None)
        if local and parsed.scheme == 'http' and parsed.netloc == '127.0.0.1:1' and not parsed.query and not parsed.fragment and (parsed.path in ('/data/status', '/stats', '/companies', '/graph/network') or parsed.path.startswith(('/companies/', '/graph/entity/', '/graph/single/', '/graph/chain/'))):
            return local(parsed.path, params)
        if parsed.hostname in ('127.0.0.1','localhost','::1'):
            raise ToolUnavailable('独立实例尚未配置此服务依赖；未探测其他本地服务')
        return super().http_get(url,params)
    def http_post(self, url, payload):
        raise ToolUnavailable('当前研究工具桥不执行外部写操作')


class ResearchToolBridge:
    def __init__(self, repo, confirmations, context_factory=IsolatedToolContext, strategies=None):
        self.repo,self.confirmations,self.context_factory=repo,confirmations,context_factory
        self.strategies = strategies
        self.industry_chain = None
        self.data_plane_gateway = None
        self._cache_lock = threading.Lock()
        self._caches: dict[str, TTLCache] = {}

    def invalidate_cache(self, principal: str | None = None) -> None:
        with self._cache_lock:
            if principal is None:
                self._caches.clear()
            else:
                self._caches.pop(principal, None)

    def _cache_for(self, principal: str) -> TTLCache:
        with self._cache_lock:
            cache = self._caches.get(principal)
            if cache is None:
                clock = getattr(self.repo, 'clock', None) or time.monotonic
                cache = TTLCache(clock=clock)
                self._caches[principal] = cache
            return cache

    def run(self, principal, session, call_id, tool_id, arguments):
        text(session,'session',200);text(call_id,'call_id',200)
        args=validate_args(tool_id,arguments)
        if tool_id=='market_overview_lookup' and not (eligible("SSE") and eligible("SZSE")):
            raise Invalid("市场概览包含沪深数据，超出本轮指定的研究范围")
        hk_daily = tool_id == 'overseas_quote_lookup' and args['market'] == '港股'
        if hk_daily:
            if not eligible("HKEX"):
                raise Invalid("本轮研究范围不包含港股")
            # The legacy daily lookup accepts a code. Even a replay must be for
            # the same, still-confirmed HKD counter, never its RMB or A-share pair.
            verified = self.confirmations.validate(principal,session,args['confirmation_id'],'SEC:HK:'+args['code'])
            if (verified.get('instrument_key') != 'HKEX:'+args['code'] or
                    verified.get('attributes',{}).get('currency') != 'HKD'):
                raise Invalid('港股历史日线仅适用于已核实的同一港币柜台')
        key=digest([principal,session,call_id,tool_id])
        fingerprint=digest(args if turn_scope() == "primary" else [args,turn_scope()])
        # Even a replay needs the still-active receipt. Read the prior result
        # only after checking the scope, in the same transaction as a new call.
        repository=InMemoryEntityRepository()
        repository.upsert_entities(DirectoryRepository([]).entities.values(), source_version="bundled")
        entities=[]
        cid=args.pop('confirmation_id',None)
        ids = args.pop('confirmation_ids',[]) if tool_id == 'research_batch' else ([cid] if cid else [])
        current_ids = {c['confirmation_id']:c for c in self.confirmations.current(principal,session)} if ids else {}
        for cid in ids:
            current=current_ids.get(cid)
            if not current:raise Invalid('需要本对话有效的实体确认')
            self.confirmations.validate(principal,session,cid,current['entity_id'])
            if current['entity_id'].startswith(('SEC:','CO:CN:A:')) and not eligible(current.get('exchange')):
                raise Invalid('该证券不在本轮用户指定的市场范围内')
            if current.get('identifiers', {}).get('exchange') in ('BSE', 'HKEX') and not hk_daily:
                if self.data_plane_gateway is None or tool_id not in (
                        'research_batch','quote_history','financials_lookup','announcement_search','announcement_document_lookup'):
                    raise Invalid('已核实证券身份，该市场不支持此查询。其他已确认证券可以继续研究。')
                check_listing(current, current['identifiers'].get('security_code'))
                if tool_id == 'quote_history' and args.get('adjust', 'none') != 'none':
                    raise Invalid('北交所和港股只提供不复权研究行情')
            elif tool_id == 'quote_history' and args.get('include_reference'):
                raise Invalid('此参考价选项仅适用于已确认的北交所或港股柜台')
            if tool_id == 'research_batch' and (current['entity_type_code']!='ENTITY_01_01'
                    or not current['entity_id'].startswith(('SEC:CN:A:', 'SEC:HK:')) or current['entity_id'] in entities):
                raise Invalid('多股查询需要本会话中不同的股票确认回执')
            definition=TOOL_REGISTRY[tool_id]
            if definition.supported_entity_types and current['entity_type_code'] not in definition.supported_entity_types:
                supported='、'.join(get_entity_type(code).type_name for code in definition.supported_entity_types)
                actual=get_entity_type(current['entity_type_code']).type_name
                raise Invalid(
                    f'{definition.name or tool_id}需要{supported}；当前确认的是{actual}。'
                    '请用 resolve_research_scope 按用户原文重新解析所需对象类型，再确认新候选；不要重新确认原快照。'
                )
            entity=repository.get(current['entity_id'])
            if entity is None or current.get('identifiers'):
                identifiers=dict(current.get('identifiers',{}))
                if current['entity_id'].startswith(('SEC:CN:A:','CO:CN:A:')):
                    identifiers={**identifiers,'security_code':current['entity_id'].rsplit(':',1)[-1],'company_code':current['entity_id'].rsplit(':',1)[-1]}
                entity=EntityInstance(entity_id=current['entity_id'],entity_type_code=current['entity_type_code'],
                                      canonical_name=current['label'],identifiers=identifiers,attributes=current.get('attributes',{}),source='本会话用户确认的目录候选')
                repository.upsert_entities([entity], source_version="confirmed")
            entities.append(entity.entity_id)
        with self.repo.session(True) as db:
            # 并发重复调用也必须先查回执，不能重复触发外部采集。
            prior=db.tools.call(key)
            if prior:
                if prior['fingerprint']!=fingerprint:raise Conflict('同一工具调用不可更改参数')
                return replay(self.data_plane_gateway,principal,session,key,prior['result'],tool_id)
            count=db.tools.count_session(principal, session, self.repo.clock()-60)[0]
            if count>=20:raise Invalid('本对话每分钟最多执行 20 次研究工具，请稍后再试')
            db.tools.create(
                identifier=key,
                principal=principal,
                session=session,
                call_id=call_id,
                tool_id=tool_id,
                fingerprint=fingerprint,
                request=canonical(arguments),
                result=None,
                created_at=self.repo.clock(),
            )
        gateway = self.data_plane_gateway
        if gateway is None:
            return self._execute(principal,session,key,tool_id,args,repository,entities,None)
        actions = SESSION_ACTIONS + (('batch',) if tool_id == 'research_batch' else ())
        budget = 45 if tool_id=='research_batch' or turn_scope() == "issuer" else 24
        with gateway.execution(actions=actions,budget=budget) as run:
            if ids:
                def still_confirmed(eid):
                    cid = next((key for key in ids if current_ids[key]["entity_id"] == eid), None)
                    if not cid:
                        raise Invalid("缺少当前对话的有效股票确认")
                    return self.confirmations.validate(principal,session,cid,eid)
                run.confirmed_entity = still_confirmed
            return self._execute(principal,session,key,tool_id,args,repository,entities,run)

    def _execute(self,principal,session,key,tool_id,args,repository,entities,run):
        definition=TOOL_REGISTRY[tool_id]
        directory_result=None
        if tool_id=='security_lookup':
            found=search_securities(args.get('code') or args.get('name'),
                **({'gateway':self.data_plane_gateway,'principal':principal} if self.data_plane_gateway else {}))
            if found['status'] in ('ok','empty'):
                usable = [row for row in found['candidates'] if row.get('usable_for_confirmation') is not False]
                repository = InMemoryEntityRepository()
                directory = DirectoryRepository(usable)
                repository.upsert_entities([directory.entities[key] for key in directory.bindings],
                                           source_version='public-directory')
            elif found['status']=='unresolved':
                directory_result={'tool_id':tool_id,'status':'ok','data':{'lookup_status':'unresolved',
                    'requires_confirmation':True,'candidates':[],'coverage':'partial','usable_for_confirmation':False},
                    'warnings':['已查名录未能核对该名称，港股中文简称可能不全，请补充证券代码。'],
                    'source':found.get('source')}
            else:
                directory_result={'tool_id':tool_id,'status':'unavailable','data':{'lookup_status':found['status']},
                    'error':'证券目录不可用，不能将失败当作未找到对象','source':found.get('source')}
        summary_dates = ()
        if directory_result is not None:
            result=directory_result
        elif definition.requires_authorization or tool_id=='event_monitor_setup':
            result={'tool_id':tool_id,'status':'needs_authorization','data':{},'error':'此能力尚未接通独立实例的授权流程，未执行操作'}
        else:
            context=self.context_factory(repository)
            if self.data_plane_gateway is not None:
                context.data_plane_gateway = self.data_plane_gateway
                context.data_plane_principal = principal
            if self.strategies is not None:
                def query_strategy(path,params):
                    from ..execution import Missing
                    try:
                        if run is not None:
                            from ..strategies.sources import session_inputs
                            with self.strategies.store.read_snapshot():
                                run.sources.extend(session_inputs(self.strategies.store, principal))
                                view=self.strategies.read(principal,params.get("strategy_id"))
                        else:
                            view=self.strategies.read(principal,params.get("strategy_id"))
                        return view[{"/evolution/status":"pool","/evolution/attribution":"attribution","/evolution/preview":"preview"}[path]]
                    except (Missing,Invalid) as exc:raise ToolUnavailable(str(exc)) from exc
                context.evolution_query=query_strategy
            if self.industry_chain is not None:
                context.industry_chain_query = lambda path, params=None: self.industry_chain.query(principal, path, params)
            executor=ToolExecutor(context,audit=False,persist_evidence=False,use_cache=False)
            answer=executor.execute(ToolRequest(tool_id=tool_id,entity_ids=entities,params=args,request_id=key,authorized=False))
            summary_dates=answer.summary_close_dates
            result=answer.model_dump(mode='json')
        result.update(evidence_id=key,request_id=key)
        encoded=canonical(result)
        if len(encoded.encode())>100_000:
            result={'tool_id':tool_id,'status':'unavailable','evidence_id':key,'error':'结果超过实例证据大小上限，请缩小 limit 或时间范围'}
            encoded=canonical(result)
        def check_subjects():
            for entity_id in entities:
                run.confirmed_entity(entity_id)
        return finish(self.repo,self.data_plane_gateway,run,principal,session,key,tool_id,result,
                      check_subjects=check_subjects if entities and run else None,summary_dates=summary_dates)

    def delivery_evidence(self, principal, session, evidence_id):
        completed = self.repo.completed_evidence(principal, evidence_id)
        return completed if completed is not None else self.evidence(principal, session, evidence_id, delivery=True)

    def evidence(self, principal, session, evidence_id, *, include_context=False, delivery=False):
        with self.repo.session() as db:
            row = db.tools.evidence(evidence_id, principal, session)
        if not row:
            raise Invalid('证据不存在或不属于当前对话')
        result = replay(self.data_plane_gateway,principal,session,evidence_id,row['result'],row['tool_id'],delivery=delivery)
        if result.get('replayed'):
            result = {k:v for k,v in result.items() if k not in ('replayed','warnings')}
        if not include_context:
            return result
        context = {'tool_id': row['tool_id']}
        if row['tool_id'] == 'query_market':
            operation = json.loads(row['request'] or '{}').get('operation')
            if operation in ('quotes', 'technical', 'news', 'brief', 'scan'):
                context['operation'] = operation
        return {'result': result, 'context': context}
