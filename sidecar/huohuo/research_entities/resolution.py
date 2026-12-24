"""组合旧实体抽取、候选检索、消歧与 Scope；目录来自既有证券搜索。"""
import re
from contextvars import copy_context
import uuid
from concurrent.futures import ThreadPoolExecutor
from . import security_search
from .extractor import Gazetteer, MentionExtractor
from .retriever import CandidateRetriever
from .disambiguator import Context, Disambiguator
from .models import EntityInstance, EntityCandidate, EntityMention
from .ports import IndexTerm
from .normalizer import normalize_text, normalize_name, qualified_security_code, security_code_token
from .scope_builder import ScopeBuilder
from .subjects import discussion_subjects
from .registry.intents import classify_intents, preferred_entity_types
from ..contracts import text, Invalid
from .stock_list import directory_fragments, split_query, stock_list_mentions
from .research_scope import eligible, research_scope, turn_scope


def _lookup(keyword, *, gateway=None,principal=None):
    qualified = qualified_security_code(keyword)
    # Search on the canonical digits. The retriever also checks the original
    # suffix so a different exchange cannot satisfy a qualified mention.
    key = keyword
    if qualified and eligible({'SZ':'SZSE','SH':'SSE','HK':'HKEX','BJ':'BSE'}[qualified[1]]):
        key = qualified[0]
    if gateway:
        return security_search.search(key,gateway=gateway,principal=principal)
    return security_search.search(key)


def directory(query='', mention_texts=None, *, gateway=None, principal=None):
    # 复用搜索模块唯一目录缓存和公共搜索回退；候选数据不接受模型自造。
    keywords=directory_fragments(query,mention_texts)
    # 单个慢源不应占完整组的等待时间。按输入顺序消费结果，复用证券搜索的目录锁和缓存。
    def lookup(key):
        return _lookup(key,gateway=gateway,principal=principal)
    if len(keywords)>1:
        with ThreadPoolExecutor(max_workers=4) as pool:
            futures=[pool.submit(copy_context().run,lookup,key) for key in keywords]
            probes=[f.result() for f in futures]
    else:
        probes=[lookup(key) for key in keywords]
    # A final comma can introduce a name or a private note. Only the full
    # listings may disambiguate it. Never teach the catalog a partial alias.
    _,last=split_query(query)
    if last and keywords and last not in keywords and len(keywords)<12:
        with research_scope(turn_scope(),catalog_only=True):
            probe=lookup(last)
        matches=[row for row in probe['candidates'] if row.get('usable_for_confirmation')
                 and any(last.casefold()==label.casefold() for label in (row['name'],*row.get('aliases',())))]
        if matches:
            keywords.append(last)
            probes.append({**probe,'candidates':matches})
    rows={};sources=[];status='ok';lookups={};issues={}
    for keyword,probe in zip(keywords,probes):
        lookups[normalize_text(keyword)]=probe['status']
        if probe.get('directory_issues'):
            issues[normalize_text(keyword)]=probe['directory_issues']
        sources.extend(probe.get('sources', [probe['source']]))
        if probe['status'] not in ('ok','empty','unresolved'):status='unavailable'
        exact = any(keyword.casefold() == label.casefold() for row in probe['candidates']
                    for label in [row['name'],*row.get('aliases',())])
        for row in probe['candidates']:
            key=(row.get('entity_id','SEC:CN:A:'+row['code']),row.get('exchange'))
            previous=rows.get(key,{})
            aliases=list(dict.fromkeys([*previous.get('aliases',[]),*row.get('aliases',[])]))
            if (not exact and not security_code_token(keyword) and keyword in row['name']
                    and keyword not in aliases and keyword != row['name']):
                aliases.append(keyword)
            if previous.get('usable_for_confirmation') and row.get('usable_for_confirmation') is False:
                row=previous
            rows[key]={**row,'aliases':aliases}
    if any(r.get('usable_for_confirmation',status=='ok') for r in rows.values()):status='ok'
    return {'rows':list(rows.values()),'status':status,'source':{'providers':sources},
            'lookup_statuses':lookups,'lookup_issues':issues,'schema_version':'2'}


def _collection_context(mentions, provider):
    """只读本次提到的集合，快照不复制成本、数量或未提到的证券。"""
    kinds = dict.fromkeys(kind for m in mentions for kind in m.dynamic_collection_types)
    collections, context = [], {}
    for kind in kinds:
        context[kind] = {'status': 'unavailable'}
        if not provider:
            continue
        try:
            collection = provider.get_collection(kind)
        except Exception:
            # 读取失败只让集合不可用，显式点名的独立对象仍能继续核对。
            continue
        if collection is None:
            context[kind] = {'status': 'not_recorded'}
        elif collection.collection_type == kind and collection.authorization_status == 'authorized':
            collections.append(collection)
            context[kind] = {'status': 'ready' if collection.member_entity_ids else 'empty',
                             'member_count': len(collection.member_entity_ids),
                             'fact_version': collection.filter_definition.get('fact_version')}
    return collections, context


def _member_status(entity_id, kind, context, collections):
    if not entity_id:
        return 'unresolved'
    if context[kind]['status'] in ('unavailable','not_recorded'):
        return context[kind]['status']
    group = next(c for c in collections if c.collection_type == kind)
    if entity_id in group.member_entity_ids:
        return 'held' if kind == 'USER_PORTFOLIO' else 'watched'
    if entity_id in group.filter_definition.get('closed_ids', ()):
        return 'closed'
    return 'not_recorded'


class DirectoryRepository:
    def __init__(self, rows, discovered=()):
        self.entities = {}
        self.bindings = {}
        for entry in Gazetteer().entities:
            self.entities[entry.entity_id] = EntityInstance(entity_id=entry.entity_id,entity_type_code=entry.entity_type_code,canonical_name=entry.canonical_name,aliases=list(entry.aliases),identifiers=dict(entry.identifiers),attributes=dict(entry.attributes),source='内置实体词典')
        for row in rows:
            code = row['code']; name = row.get('name') or row.get('canonical_name')
            if not name: continue
            row_kind = row.get('kind', 'stock')
            if row_kind not in ('stock','fund','index'):continue
            if row_kind=='stock' and not security_search._rows([row]):continue
            if row_kind == 'stock':
                # A verified counter is not an authorization to invent a domestic issuer.
                pairs = [('SEC:HK:' + code, 'ENTITY_01_01')] if row.get('exchange') == 'HKEX' else [
                    ('SEC:CN:A:' + code, 'ENTITY_01_01')]
                if row.get('exchange') not in ('HKEX', 'BSE'):
                    pairs.append(('CO:CN:A:' + code, 'ENTITY_02_01'))
            else:
                pairs = [(row['entity_id'],row['entity_type_code'])]
            for eid, kind in pairs:
                identifiers = row.get('identifiers') or {'security_code':code,'company_code':code}
                self.entities[eid] = EntityInstance(entity_id=eid,entity_type_code=kind,canonical_name=name,
                    aliases=row.get('aliases',[]),identifiers=identifiers,attributes=row.get('attributes',{}),source='证券目录关联上市公司' if row_kind=='stock' else '公开证券目录')
                self.bindings[eid] = row
        for entity in discovered:
            self.entities[entity.entity_id] = entity
    def get(self, eid): return self.entities.get(eid)
    def find_by_identifier(self,key,value): return [e for e in self.entities.values() if e.identifiers.get(key)==value]
    def find_by_name(self,name,*,type_codes=None,limit=30):
        return [EntityCandidate(entity_id=e.entity_id,entity_type_code=e.entity_type_code,canonical_name=e.canonical_name,confidence=.95,source=e.source,match_reason=['name_match']) for e in self.entities.values() if (not type_codes or e.entity_type_code in type_codes) and normalize_name(name) in [normalize_name(n) for n in [e.canonical_name,*e.aliases]]][:limit]
    def terms(self):
        return [IndexTerm(n,e.entity_id,e.entity_type_code) for e in self.entities.values() for n in [e.canonical_name,*e.aliases,*([e.identifiers['index_code']] if e.entity_type_code=='ENTITY_01_03' and e.identifiers.get('index_code') and not e.identifiers['index_code'].isdigit() else [])]]


def resolve(query, catalog=None, prior=(), mention_texts=None, *, collection_provider=None):
    query=text(query,'query',2000)
    catalog=catalog if catalog is not None else directory(query,mention_texts)
    repo=DirectoryRepository(catalog['rows'],catalog.get('discovered_entities',()));extractor=MentionExtractor()
    mentions=extractor.extract(query,extractor.build_trie(repo.terms()))
    if mention_texts is not None:
        if not isinstance(mention_texts,list) or len(mention_texts)>12:raise Invalid('提及列表无效')
        cursor = 0
        occupied = []
        for index,raw in enumerate(mention_texts):
            raw=text(raw,'mention',100)
            if raw not in query:raise Invalid('提及必须来自用户原文')
            start=query.find(raw, cursor)
            if start < 0:
                # A model may supply mentions out of order. Never reuse a span
                # already covered by a longer name (比亚迪电子 vs 比亚迪).
                start=query.find(raw)
                while start >= 0 and any(a < start+len(raw) and start < b for a,b in occupied):
                    start=query.find(raw,start+1)
            if start < 0:continue
            end=start+len(raw)
            occupied.append((start,end))
            cursor=max(cursor,end)
            if any(m.start_offset<=start and m.end_offset>=end for m in mentions):continue
            # 模型可提取原文片段，但候选 ID 只能来自目录；部分名称匹配仍需用户选择。
            matches=[e for e in repo.entities.values() if not security_code_token(raw)
                     and any(raw.casefold() in n.casefold() for n in [e.canonical_name,*e.aliases])]
            exact = [e for e in matches if any(raw.casefold()==n.casefold() for n in [e.canonical_name,*e.aliases])]
            matches = exact or matches
            # A caller may echo a whole question as one hint. It must not
            # erase a more precise, independently extracted name or code.
            if not matches and any(start <= m.start_offset and end >= m.end_offset
                                   and (m.candidate_entity_ids or security_code_token(m.raw_text)
                                        or m.dynamic_collection_types) for m in mentions):
                continue
            mentions=[m for m in mentions if not(start<=m.start_offset and end>=m.end_offset)]
            mentions.append(EntityMention(mention_id='TEXT_'+str(index),raw_text=raw,normalized_text=raw,start_offset=start,end_offset=end,candidate_entity_ids=[e.entity_id for e in matches],entity_type_candidates=list({e.entity_type_code for e in matches})))
    mentions.sort(key=lambda m:m.start_offset)
    collections, collection_context = _collection_context(mentions, collection_provider)
    members = {'stock:'+eid.removeprefix('SEC:CN:A:') for collection in collections
               if collection.collection_type=='USER_PORTFOLIO' for eid in collection.member_entity_ids
               if eid.startswith('SEC:CN:A:')}
    intents=classify_intents(query);context=Context([i.intent_code for i in intents],preferred_entity_types(intents),members)
    lookups=catalog.get('lookup_statuses',{})
    retriever=CandidateRetriever(repo);disambiguator=Disambiguator(repo)
    resolved=[]
    named_list = bool(mention_texts and mention_texts == stock_list_mentions(query,catalog['rows']))
    for m in mentions:
        local=context
        # 同一句显式区分公司和股票时，按提及后的类型词保留两个身份。
        qualifier=re.match(r'^\s*(?:的\s*)?(股票|股价|证券|公司|指数基金|基金|ETF)',query[m.end_offset:], re.I)
        suffix=qualifier.group(1) if qualifier else None
        candidates=retriever.retrieve(m)
        if suffix in ('股票','股价','证券') or not suffix and ('股票' in query or '个股' in query or collection_context or named_list):
            local=Context(['QUOTE_CHECK'] if suffix else [*context.intent_codes,'STOCK_ANALYSIS'],['ENTITY_01_01'],context.portfolio_members)
            # 多只证券同名或同码时，发行公司不作为额外的证券选项。单一公司/股票对仍保留关联。
            if len(candidates)>2:
                issuers={c.entity_id.replace('SEC:CN:A:', 'CO:CN:A:') for c in candidates
                         if c.entity_id.startswith('SEC:CN:A:')}
                candidates=[c for c in candidates if c.entity_id not in issuers]
        elif suffix=='公司':
            local=Context([],['ENTITY_02_01'],context.portfolio_members)
        elif suffix:
            local=Context([],['ENTITY_01_02'],context.portfolio_members)
        # 同码股票的旧确认不能替代这次明确的指数请求。普通代码查询仍由用户消歧。
        numeric_code = re.fullmatch(r'\d{6}(?:\.(?:SH|SZ))?', m.raw_text, re.I)
        if numeric_code and not suffix:
            # A leading instrument type is as explicit as a trailing one.
            prefix = re.search(r'(股票|个股|基金|ETF)\s*$', query[:m.start_offset], re.I)
            if prefix:
                suffix = '股票' if prefix[1] in ('股票','个股') else '基金'
        if numeric_code or (suffix and any(c.entity_type_code == 'ENTITY_01_03' for c in candidates)):
            after = query[m.end_offset:]
            explicit_index = not suffix and (re.match(r'^\s*(?:的\s*)?(?:指数(?!基金)|点位)', after)
                              or re.search(r'指数\s*$', query[:m.start_offset])
                              or (len(mentions) == 1 and not re.search(r'股票|证券|公司|基金|ETF|股价', query, re.I)
                                  and re.search(r'\d{3,}(?:\.\d+)?\s*点(?!钟)', after)))
            if explicit_index or suffix:
                allowed = ('ENTITY_01_03',) if explicit_index else (
                    ('ENTITY_01_01', 'ENTITY_02_01') if suffix in ('股票','股价','证券','公司')
                    else ('ENTITY_01_02',))
                candidates = [c for c in candidates if c.entity_type_code in allowed]
                m = m.model_copy(update={'candidate_entity_ids':[c.entity_id for c in candidates]})
        item=disambiguator.resolve(m,candidates,local)
        # A keyword such as 回购 in the question describes the research
        # purpose. It is not an additional company for the user to confirm.
        if named_list and item.resolution_reason=='type_only_term' and m.raw_text not in mention_texts:
            continue
        if not item.candidates and lookups.get(m.raw_text) in ('unavailable','stale'):
            item.resolution_reason='directory_unavailable'
        resolved.append(item)
    mentions=resolved
    for m in mentions:
        if m.resolution_status!='ambiguous' or any(w in query for w in ('公司','股票','证券','指数','基金')):continue
        matches=[c for c in prior if c['entity_id'] in m.candidate_entity_ids
                 and m.raw_text in c.get('mention_texts',[c['mention']])
                 and (not any(i.intent_code=='QUOTE_CHECK' for i in intents) or 'quote_snapshot' in c.get('operations',[]))]
        if len({c['entity_id'] for c in matches})==1:
            m.resolved_entity_id=matches[0]['entity_id'];m.resolution_status='resolved';m.resolution_reason='conversation_confirmation'
    # An adjacent explicit name may disambiguate a same-code index/stock; the
    # numeric code alone never proves the type. Preserve name/code conflicts.
    for index,m in enumerate(mentions):
        if m.resolution_status != 'ambiguous' or not security_code_token(m.raw_text):continue
        neighbors=[n for n in mentions[max(0,index-1):index+2] if n is not m and n.resolved_entity_id
                   and n.resolution_status=='resolved' and not security_code_token(n.raw_text)
                   and re.fullmatch(r'[\s（(]*',query[min(n.end_offset,m.end_offset):max(n.start_offset,m.start_offset)])]
        ids={n.resolved_entity_id for n in neighbors} & set(m.candidate_entity_ids)
        if len(ids)==1:
            m.resolved_entity_id=next(iter(ids));m.resolution_status='resolved';m.resolution_reason='explicit_adjacent_name'
    # 单纯换名称/代码继续讨论时沿用本会话身份；明确公司/股票或新任务意图仍重新消歧。
    if all(i.intent_code=='GENERAL_RESEARCH' for i in intents) and not any(word in query for word in ('公司','股票','证券')):
        known={c['entity_id'] for c in prior}
        for m in mentions:
            matches=known & set(m.candidate_entity_ids)
            if (m.resolution_reason or '').startswith('company_security_pair:') and len(matches)==1:
                m.resolved_entity_id=next(iter(matches))
                m.resolution_reason='company_security_pair:conversation_confirmation'
    mentions=[m.model_copy(update={'candidates':[],'candidate_entity_ids':[],'resolved_entity_id':None,'resolution_status':'unresolved','resolution_reason':'候选过多，请提供更完整名称'}) if len(m.candidates)>8 else m for m in mentions]
    # 代词只引用本会话有效的结构化确认；多个对象始终保持歧义。
    unique={c['entity_id']:c for c in prior}
    for match in re.finditer(r'它们|他们|这两家|这家公司|这只股票|它|该公司|该股',query):
        if any(match.start()<m.end_offset and match.end()>m.start_offset for m in mentions):continue
        candidates=[EntityCandidate(entity_id=c['entity_id'],entity_type_code=c['entity_type_code'],canonical_name=c['label'],confidence=1,source='本会话用户确认') for c in unique.values()]
        if not candidates:continue
        mentions.append(EntityMention(mention_id='REF_'+str(match.start()),raw_text=match.group(),start_offset=match.start(),end_offset=match.end(),candidate_entity_ids=list(unique),candidates=candidates,resolution_status='resolved' if len(candidates)==1 else 'ambiguous',resolved_entity_id=next(iter(unique)) if len(candidates)==1 else None,confidence=1,resolution_reason='conversation_confirmation'))
    result=ScopeBuilder().build(request_id=str(uuid.uuid4()),raw_query=query,intents=intents,mentions=mentions,collections=collections,tools=[],tool_warnings=[],
        collection_statuses={key:value['status'] for key,value in collection_context.items()}).model_dump(mode='json')
    result.update(mentions=[m.model_dump(mode='json') for m in mentions],discussion_subjects=[s.model_dump(mode='json') for s in discussion_subjects(mentions,query)],confirmation_protocol='discussion_subjects_v1',provider_status=catalog['status'],source=catalog['source'],source_expires_at=catalog.get('expires_at'),requires_confirmation=True,identity_schema_version=catalog.get('schema_version'))
    result['candidates']=[c.model_dump(mode='json') for m in mentions for c in m.candidates]
    if collection_context:result['collection_context']=collection_context
    for subject in result['discussion_subjects']:
        if collection_context:
            subject['collection_status'] = {kind:_member_status(subject.get('primary_entity_id'),kind,
                                              collection_context,collections) for kind in collection_context}
            if not subject.get('primary_entity_id') and subject['candidates']:
                # Pin the alternatives to the same fact version as unambiguous
                # rows. Only the chosen status is returned to the caller.
                subject['_candidate_collections'] = {
                    c['entity_id']: {kind: _member_status(c['entity_id'], kind, collection_context, collections)
                                     for kind in collection_context}
                    for c in subject['candidates']
                }
        key = normalize_text(subject['raw_text'])
        if key in lookups:
            subject['lookup_status']=lookups[key]
            if not subject['candidates'] and key in catalog.get('lookup_issues', {}):
                subject['directory_issues']=catalog['lookup_issues'][key]
    details={}
    for candidate in result['candidates']:
        eid=candidate['entity_id'];entity=repo.get(eid);previous=unique.get(eid,{})
        binding=repo.bindings.get(eid,{})
        evidence=catalog.get('discovered_evidence',{}).get(eid) or binding.get('source_evidence') or previous.get('source_evidence')
        details[eid]={'identifiers':dict(entity.identifiers if entity else previous.get('identifiers',{})),
            'attributes':dict(entity.attributes if entity else previous.get('attributes',{})),
            'source_evidence':evidence,
            'instrument_key':binding.get('instrument_key') or previous.get('instrument_key'),
            'identity_version':binding.get('identity_version') or previous.get('identity_version'),
            'expires_at':binding.get('expires_at') or (evidence.get('expires_at') if isinstance(evidence,dict) else None) or catalog.get('expires_at'),
            'usable_for_confirmation':binding.get('usable_for_confirmation', catalog['status']=='ok' or entity is not None and entity.source=='内置实体词典')}
    result['entity_details']=details
    if not mentions:result['clarification_questions'].append('请补充完整名称或代码；当前未识别出可确认对象。')
    if catalog['status']!='ok':result['clarification_questions'].append('实体目录暂不可用，不能把数据源失败当作对象不存在；请重试。')
    return result
