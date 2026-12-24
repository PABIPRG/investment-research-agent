import test from 'node:test'
import assert from 'node:assert/strict'
import {confirmationQuestions,choicesFromAnswer,createEntityConfirmationTool,nativeEntityQuestion} from '../product/chat/entity-tools.js'
import {legacyEntityQuestionType,questionEntityTypes} from '../product/ui/dsh/entity-questions.js'
import {parseEntityQuestionId,entityQuestionId} from '../product/entities/presentation.js'
import {installStockResearch} from '../product/chat/stock-research.js'
const candidate={entity_id:'SEC:CN:A:002518',entity_type_code:'ENTITY_01_01',canonical_name:'科士达'}
const snapshot={mentions:[{mention_id:'m1',raw_text:'科士达',candidates:[candidate]}]}
test('聊天与证券选择器都显示市场和柜台币种，旧版市场缩写仍按唯一完整标签匹配',()=>{
  const stock={...snapshot,entity_details:{[candidate.entity_id]:{identifiers:{exchange:'SZSE'}}}}
  const q=confirmationQuestions(stock)[0]
  assert.equal(q.options[0].label,'股票 · 科士达 · 002518 · 深市')
  for (const label of [q.options[0].label, '股票 · 科士达 · 002518 · SZSE']) {
    assert.deepEqual(choicesFromAnswer(stock,{answers:[{id:q.id,selected:[label]}]}),{m1:candidate.entity_id})
  }
  const counters={mentions:[{mention_id:'m1',raw_text:'比亚迪股份',candidates:[
    {...candidate,entity_id:'SEC:HK:01211',canonical_name:'BYD COMPANY'},
    {...candidate,entity_id:'SEC:HK:81211',canonical_name:'BYD COMPANY-R'},
  ]}],entity_details:{
    'SEC:HK:01211':{identifiers:{exchange:'HKEX'},attributes:{currency:'HKD'}},
    'SEC:HK:81211':{identifiers:{exchange:'HKEX'},attributes:{currency:'CNY'}},
  }}
  const hk=confirmationQuestions(counters)[0]
  assert.match(hk.options[0].label,/01211 · 香港 · 港币/)
  assert.match(hk.options[1].label,/81211 · 香港 · 人民币/)
  assert.deepEqual(choicesFromAnswer(counters,{answers:[{id:hk.id,selected:[hk.options[1].label]}]}),{m1:'SEC:HK:81211'})
})
test('已过期的旧回执提示重查，不能回填或拿新候选代替用户回答',()=>{
  const saved={...snapshot,mentions:[{...snapshot.mentions[0],confirmation:{confirmation_id:'old',expires_at:1}},
    {mention_id:'m2',raw_text:'待核实',candidates:[candidate]}]}
  const questions = confirmationQuestions(saved)
  assert.equal(questions.length,2)
  assert.match(questions[0].question,/过期/)
  assert.deepEqual(questions[0].options.map((o:any)=>o.label),['暂时跳过'])
})
test('确认对象使用宿主工具管线，只接受本次提问的成功结果，不重复派发', async () => {
  const questions = confirmationQuestions(snapshot)
  const answer = { answers: [{ id: questions[0].id, selected: [0] }] }
  const exec = { agent: {}, signal: new AbortController().signal, callId: 'q', rootCallId: 'root', token: {} }
  for (const kind of ['legacy', 'setExecutor', 'setRoot']) {
    let count = 0
    const ask = nativeEntityQuestion({ tools: {
      [kind]() {},
      async execute(input: any) {
        count++
        assert.equal(input.agent, exec.agent)
        assert.equal(input.signal, exec.signal)
        if (kind === 'legacy') {
          assert.equal(input.name, 'ask_user_question')
          assert.equal(input.parent, exec.token)
          assert.equal(input.rootCallId, 'root')
          assert.deepEqual(input.arguments, { timeout: -1, questions })
          return { isError: false, value: answer }
        }
        assert.deepEqual(input.calls, [{ type: 'tool-call', name: 'ask_user_question', id: 'q:entities',
          arguments: JSON.stringify({ timeout: -1, questions }) }])
        return { results: [{ callId: 'q:entities', result: { isError: false, value: answer } }] }
      },
    } } as any)
    assert.deepEqual(await ask(questions, exec as any), answer)
    assert.equal(count, 1)
  }
  for (const results of [[], [{ callId: 'other', result: { isError: false, value: answer } }],
    [{ callId: 'q:entities', result: { value: answer } }],
    [{ callId: 'q:entities', result: { isError: true } }]]) {
    const ask = nativeEntityQuestion({ tools: { setRoot() {}, async execute() { return { results } } } } as any)
    await assert.rejects(ask(questions, exec as any), /对象确认/)
  }
})
test('对象类型前置并携带类型编码，旧版待回答标签仍可提交',()=>{
 const label=confirmationQuestions(snapshot)[0].options[0].label
 assert.equal(label,'股票 · 科士达 · 002518')
 assert.equal(questionEntityTypes(confirmationQuestions(snapshot)[0]).get(label),'ENTITY_01_01')
 assert.equal(legacyEntityQuestionType('科士达 · 股票 · 002518'),'ENTITY_01_01')
 assert.equal(legacyEntityQuestionType('上市公司 · 科士达 · 002518'),'ENTITY_02_01')
 assert.equal(legacyEntityQuestionType('重新说明对象'),undefined)
 assert.deepEqual(choicesFromAnswer(snapshot,{answers:[{id:confirmationQuestions(snapshot)[0].id,selected:[label]}]}),{m1:candidate.entity_id})
 assert.deepEqual(choicesFromAnswer(snapshot,{answers:[{id:entityQuestionId('m1',['ENTITY_02_01']),selected:[label]}]}),{})
 assert.deepEqual(choicesFromAnswer(snapshot,{answers:[{id:'m1',selected:['科士达 · 股票 · 002518']}]}),{m1:candidate.entity_id})
})
test('原生确认只能映射唯一精确选项，文字声明/自由输入/跳过不确认',()=>{
 const label=confirmationQuestions(snapshot)[0].options[0].label
 assert.deepEqual(choicesFromAnswer(snapshot,{answers:[{id:'m1',selected:[label]}]}),{m1:candidate.entity_id})
 for(const answer of [{answers:[{id:'m1',selected:[]}]},{answers:[{id:'m1',selected:[label],custom:'不是这个'}]},{answers:[{id:'m1',selected:['已确认']}]},{pending:true},{answers:[{id:'m1',selected:[label]},{id:'m1',selected:[label]}]}])assert.deepEqual(choicesFromAnswer(snapshot,answer),{})
})

test('旧 reconfirm 参数不能强制重复询问已确认对象',async(t)=>{
 const receipt={confirmation_id:'saved',entity_id:candidate.entity_id}
 t.mock.method(globalThis,'fetch',async()=>Response.json({...snapshot,mentions:[{...snapshot.mentions[0],confirmation:receipt}]}))
 const tool=createEntityConfirmationTool('http://127.0.0.1:1','fixture',async()=>{throw Error('不应再次发问')})
 const result:any=await tool.execute({snapshot_id:'original',version:'v1',reconfirm:true},{agent:{session:{id:'chat-a'}},callId:'repeat',signal:new AbortController().signal} as any)
 assert.equal(result.confirmations[0].confirmation_id,'saved')
 assert.deepEqual(result,JSON.parse(JSON.stringify(result)),'复用确认回执也必须能由 DSH 无损保存')
})

test('同会话并发重复调用只发起一道原生问题并保存一次',async(t)=>{
 let asks=0,saves=0,answer!:(value:any)=>void,asked!:()=>void
 const started=new Promise<void>(resolve=>asked=resolve)
 t.mock.method(globalThis,'fetch',async(url:any)=>{
  if(new URL(url).pathname==='/entities/snapshot')return Response.json(snapshot)
  saves++;return Response.json({confirmations:[{confirmation_id:'saved',entity_id:candidate.entity_id}]})
 })
 const tool=createEntityConfirmationTool('http://127.0.0.1:1','fixture',async()=>{asks++;asked();return new Promise(resolve=>answer=resolve)})
 const exec=(callId:string)=>({agent:{session:{id:'chat-a'}},callId,signal:new AbortController().signal} as any)
 const first=tool.execute({snapshot_id:'one',version:'v1'},exec('first'))
 await started
 const second=tool.execute({snapshot_id:'two',version:'v2'},exec('second'))
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(asks,1)
 answer({answers:[{id:'m1',selected:[confirmationQuestions(snapshot)[0].options[0].label]}]})
 const results:any[]=await Promise.all([first,second])
 assert.equal(saves,1);assert.equal(results[0].confirmations[0].confirmation_id,results[1].confirmations[0].confirmation_id)
})

test('同一讨论对象只问一次，答案只提交对象组，不展开原文提及',()=>{
 const grouped={mentions:[{mention_id:'name',raw_text:'平安银行',candidates:[candidate]},{mention_id:'code',raw_text:'000001',candidates:[candidate]}],discussion_subjects:[{subject_id:'subject-1',raw_text:'平安银行 / 000001',mention_ids:['name','code'],primary_entity_id:candidate.entity_id,candidates:[candidate]}]}
 const questions=confirmationQuestions(grouped)
 assert.equal(questions.length,1)
 assert.equal(parseEntityQuestionId(questions[0].id)?.subject,'subject-1')
 assert.deepEqual(choicesFromAnswer(grouped,{answers:[{id:questions[0].id,selected:[questions[0].options[0].label]}]}),{'subject-1':candidate.entity_id})
 assert.deepEqual(choicesFromAnswer(grouped,{answers:[{id:'name',selected:[questions[0].options[0].label]}]}),{})
 assert.equal(confirmationQuestions({...grouped,discussion_subjects:[{...grouped.discussion_subjects[0],confirmation:{confirmation_id:'saved'}}]}).length,0)
})

const partial = {
  discussion_subjects: [
    { subject_id: 'known', raw_text: '科士达', candidates: [candidate], primary_entity_id: candidate.entity_id },
    { subject_id: 'absent', raw_text: '合成未知', candidates: [], lookup_status: 'empty' },
    { subject_id: 'outage', raw_text: '合成临时', candidates: [], lookup_status: 'unavailable' },
  ],
}
test('逐项追问未命中和目录异常，只提交有效选择，补充代码仍需重新解析确认', async (t) => {
  let submitted: any
  t.mock.method(globalThis, 'fetch', async (url: any, init: any) => {
    if (new URL(url).pathname === '/entities/snapshot') return Response.json(partial)
    submitted = JSON.parse(init.body)
    return Response.json({ confirmations: [{ confirmation_id: 'saved', entity_id: candidate.entity_id }] })
  })
  const tool = createEntityConfirmationTool('http://127.0.0.1:1', 'fixture', async (questions: any[]) => {
    assert.equal(questions.length, 3)
    assert.match(questions[1].question, /合成未知.*(?:代码|名称)/)
    assert.match(questions[2].question, /合成临时.*暂不可用/)
    assert.doesNotMatch(questions[2].question, /没有找到|未匹配/)
    return { answers: [
      { id: questions[0].id, selected: [questions[0].options[0].label] },
      { id: questions[1].id, selected: [], custom: '688321' },
      { id: questions[2].id, selected: ['暂时跳过'] },
    ] }
  })
  const result: any = await tool.execute({ snapshot_id: 'one', version: 'v1' },
    { agent: { session: { id: 'chat-a' } }, callId: 'multi', signal: new AbortController().signal } as any)
  assert.deepEqual(submitted.choices, { known: candidate.entity_id })
  assert.equal(result.confirmations.length, 1)
  assert.deepEqual(result.unresolved, [
    { raw_text: '合成未知', reason: 'empty', clarification: '688321' },
    { raw_text: '合成临时', reason: 'unavailable' },
  ])
  assert.match(result.guidance, /重新解析/)
})

test('已确认的一项继续有效，跳过或候选过期的项不产生新确认', async (t) => {
  const receipt = { confirmation_id: 'existing', entity_id: candidate.entity_id }
  const mixed = { discussion_subjects: [
    { ...partial.discussion_subjects[0], confirmation: receipt },
    { subject_id: 'other', raw_text: '合成能源', candidates: [{ ...candidate, entity_id: 'SEC:CN:A:001297' }] },
    { subject_id: 'expired', raw_text: '合成过期', candidates: [{ ...candidate, entity_id: 'SEC:CN:A:688111' }] },
  ], entity_details: { 'SEC:CN:A:688111': { expires_at: 1 } } }
  t.mock.method(globalThis, 'fetch', async (url: any) => {
    assert.equal(new URL(url).pathname, '/entities/snapshot')
    return Response.json(mixed)
  })
  const tool = createEntityConfirmationTool('http://127.0.0.1:1', 'fixture', async (questions: any[]) => {
    assert.equal(questions.length, 2)
    assert.match(questions[1].question, /过期/)
    return { answers: [] }
  })
  const result: any = await tool.execute({ snapshot_id: 'one', version: 'v1' },
    { agent: { session: { id: 'chat-a' } }, callId: 'multi', signal: new AbortController().signal } as any)
  assert.deepEqual(result.confirmations, [receipt])
  assert.deepEqual(result.unresolved.map((item: any) => item.raw_text), ['合成能源', '合成过期'])
})

test('直接点名多只持仓先走既有解析与原生确认，普通查码、摘录、写操作不触发', async () => {
  const calls: any[] = []
  let step: any
  const agent = { session: { id: 'chat-a' } }
  installStockResearch({
    on(event: string, hook: any) { assert.equal(event, 'agent/pre-step'); step = hook },
    tools: { execute: async (call: any) => {
      calls.push(call)
      return call.name === 'resolve_research_scope'
        ? { isError: false, value: { ok: true, data: { snapshot_id: 'snap', version: 'v', explicit_stock_list: true, discussion_subjects: partial.discussion_subjects } } }
        : { isError: false, value: { confirmations: [{ confirmation_id: 'native-receipt', entity_id: candidate.entity_id }] } }
    } },
  } as any)
  const query = '帮我看下我的持仓：合成能源、合成医药、合成光学'
  const send = (value: string, kind = 'user', signal = new AbortController().signal) =>
    step({ agent, signal }, async () => ({ kind: 'accept', messages: [
      { id: 'msg', source: { kind }, content: [{ type: 'text', text: value }] },
    ] }))
  for (const value of ['帮我看下我的持仓：合成能源', '只查股票代码：合成能源、合成医药', '把合成能源、合成医药加到我的自选',
    '分析我的持仓：合成能源100股、合成医药200股', '请解释我的持仓，成本和盈亏，怎么计算？', '帮我分析这几只股票：甲乙、丙丁，别去搜索']) {
    await send(value)
  }
  await send(query, 'huohuo-selection-reference')
  assert.equal(calls.length, 0)
  const signal = new AbortController().signal
  const [decision] = await Promise.all([send(query, 'user', signal), send(query, 'user', signal)])
  assert.deepEqual(calls.map(c => c.name), ['resolve_research_scope', 'confirm_research_entities'])
  assert.deepEqual(calls[0].arguments, { query })
  assert.deepEqual(calls[1].arguments, { snapshot_id: 'snap', version: 'v' })
  assert.equal(calls[1].agent, agent)
  assert.equal(calls[1].signal, signal)
  assert.equal(decision.messages[0].content[0].text, query)
  assert.match(decision.messages[1].content[0].text, /native-receipt/)
  await send(query)
  assert.equal(calls.length, 4)
})

test('取消或拒绝本轮后不能继续调用确认，也不把工具失败说成未命中', async () => {
  const controller = new AbortController()
  let step: any
  let calls = 0
  const query = '帮我看下我的持仓：合成能源、合成光学'
  const messages = [{ id: 'user-a', source: { kind: 'user' }, content: [{ type: 'text', text: query }] }]
  installStockResearch({
    on(_event: string, hook: any) { step = hook },
    tools: { execute: async () => {
      calls++
      if (calls === 1) controller.abort()
      return { isError: true }
    } },
  } as any)
  const send = (kind: string, signal: AbortSignal) => step({ agent: { session: { id: 'cancel' } }, signal },
    async () => ({ kind, messages }))
  await send('reject', controller.signal)
  assert.equal(calls, 0)
  await assert.rejects(send('accept', controller.signal), { name: 'AbortError' })
  assert.equal(calls, 1)
  const result = await send('accept', new AbortController().signal)
  assert.equal(calls, 2)
  assert.match(result.messages[1].content[0].text, /暂时不可用/)
})

test('服务端返回整份最新状态，作答时过期的旧回执不能拼回结果', async (t) => {
  const expired = { confirmation_id: 'expired-while-answering', entity_id: 'SEC:CN:A:600001' }
  const next = { confirmation_id: 'valid', entity_id: candidate.entity_id }
  const stale = { subject_id: 'first', raw_text: '早期', reason: 'stale' }
  const now = { discussion_subjects: [
    { subject_id: 'first', raw_text: '早期', confirmation: expired, candidates: [] },
    { subject_id: 'last', raw_text: '最新', candidates: [candidate] },
  ] }
  t.mock.method(globalThis, 'fetch', async (url: any) => new URL(url).pathname === '/entities/snapshot'
    ? Response.json(now)
    : Response.json({ confirmations: [next], unresolved: [stale], subject_states: [] }))
  const tool = createEntityConfirmationTool('http://127.0.0.1:1', 'fixture', async (questions: any[]) => ({
    answers: [{ id: questions[0].id, selected: [questions[0].options[0].label] }],
  }))
  const result: any = await tool.execute({ snapshot_id: 'r09', version: 'v1' },
    { agent: { session: { id: 'chat-a' } }, callId: 'r09', signal: new AbortController().signal } as any)
  assert.deepEqual(result.confirmations, [next])
  assert.deepEqual(result.unresolved, [stale])
  assert.doesNotMatch(JSON.stringify(result), /expired-while-answering/)
})

test('七股原文及混排先确认，普通对话、指令和金额不进入证券名单', async () => {
  const calls: string[] = []
  let hook: any
  installStockResearch({
    on(_event: string, cb: any) { hook = cb },
    tools: { execute: async (call: any) => {
      calls.push(call.name)
      return call.name === 'resolve_research_scope'
        ? { isError: false, value: { ok: true, data: { snapshot_id: 's', version: 'v', explicit_stock_list: true, discussion_subjects: [{}] } } }
        : { isError: false, value: { confirmations: [] } }
    } },
  } as any)
  const send = (text: string) => hook({ agent: { session: { id: 'a' } }, signal: new AbortController().signal },
    async () => ({ kind:'accept', messages:[{ id:'a', source:{ kind:'user' }, content:[{ type:'text', text }] }] }))
  for (const text of ['看看天气、买菜、明天出门', '买入00700、300149', '请分析沪深、北交所的区别',
    '帮我分析股票影石创新、奥比中光的交易记录', '帮我看看股票影石创新、奥比中光，交易怎么做？',
    '帮我分析我的持仓：某某公司100股、另一个200股', '例如分析股票甲、乙、丙']) await send(text)
  assert.deepEqual(calls, [])
  for (const text of ['帮我看一下中国铀业、睿智医药、影石创新、奥比中光、长鑫科技、贝特瑞和腾讯控股，最近有什么变化？',
    '帮我看一下00700、1211.HK、影石创新、920185.BJ，最近有什么变化？',
    '帮我分析中国铀业（001280）、腾讯控股（00700）',
    '帮我分析影石创新、奥比中光，最近 5 个交易日有什么变化？',
    '看看我的持仓：中国铀业、影石创新，最近5个交易日走势怎么样？',
    '帮我分析股票影石创新、00700、1211.HK，重点看 2026 年第三季度的财报',
    '帮我看一下影石创新、奥比中光、00700，最近 5 天内有回购吗？',
    '帮我看看睿智医药、影石创新、00700最近一周怎么样？']) await send(text)
  assert.deepEqual(calls, Array(8).fill(['resolve_research_scope', 'confirm_research_entities']).flat())
})

test('多股解析和确认遵守三系宿主接口，同一轮并发只派发一次', async () => {
  for (const mode of ['legacy', 'setExecutor', 'setRoot']) {
    const calls: string[] = []
    const ids = new Set<string>()
    const agent = { session: { id: 'research' } }
    const signal = new AbortController().signal
    const text = '帮我分析股票中国铀业、睿智医药、影石创新、奥比中光、长鑫科技'
    let hook: any
    installStockResearch({
      on(_event: string, cb: any) { hook = cb },
      tools: { [mode]() {}, async execute(input: any) {
        assert.equal(input.agent, agent)
        assert.equal(input.signal, signal)
        const legacy = mode === 'legacy'
        if (!legacy) assert.equal(input.calls.length, 1)
        const call = legacy ? input : input.calls[0]
        const id = legacy ? call.callId : call.id
        if (!legacy) assert.equal(call.type, 'tool-call')
        assert.match(id, /^hh-list-/)
        ids.add(id)
        const resolving = call.name === 'resolve_research_scope'
        calls.push(call.name)
        assert.deepEqual(legacy ? call.arguments : JSON.parse(call.arguments),
          resolving ? { query: text } : { snapshot_id: 's', version: 'v' })
        const result = { isError: false, value: resolving
          ? { ok: true, data: { snapshot_id: 's', version: 'v', explicit_stock_list: true, discussion_subjects: [{}] } }
          : { confirmations: [{confirmation_id:'verified'}] } }
        return legacy ? result : { results: [{ callId: id, result }] }
      } },
    } as any)
    const send = () => hook({ agent, signal }, async () => ({ kind:'accept',
      messages:[{ id:'m', source:{kind:'user'}, content:[{type:'text', text}] }] }))
    const results = await Promise.all([send(), send()])
    assert.deepEqual(calls, ['resolve_research_scope','confirm_research_entities'])
    assert.equal(ids.size, 2)
    for (const {messages} of results) assert.match(messages[1].content[0].text, /verified/)
  }
})

test('批量回执丢失、错配、重复或出错时不补发，不把未知结果当确认', async () => {
  for (const stage of [1, 2]) for (const fault of ['empty','wrong','duplicate','error','missing','no-value','malformed']) {
    let hook: any, count=0
    installStockResearch({
      on(_event:string, cb:any) { hook=cb },
      tools: { setRoot() {}, async execute({calls}:any) {
        const callId=calls[0].id
        const value = ++count===1 ? {ok:true,data:{snapshot_id:'s',version:'v',explicit_stock_list:true,discussion_subjects:[{}]}}
          : {confirmations:[{confirmation_id:'not-accepted'}]}
        const row = {callId,result:{isError:false,value}}
        if(count!==stage)return {results:[row]}
        if(fault==='missing')return {}
        if(fault==='empty')return {results:[]}
        if(fault==='duplicate')return {results:[row,row]}
        if(fault==='malformed')return {results:[{callId,result:{isError:false,value:
          stage===1 ? {ok:true} : {confirmations:[null]}}}]}
        if(fault==='wrong')return {results:[{...row,callId:'other'}]}
        return {results:[{callId,result:fault==='error'?{isError:true,value}:{isError:false}}]}
      } },
    } as any)
    const {messages}=await hook({agent:{session:{id:'a'}},signal:new AbortController().signal},async()=>({
      kind:'accept',messages:[{id:'m',source:{kind:'user'},content:[{type:'text',text:'核对股票00700、920185'}]}]}))
    assert.equal(count,stage)
    assert.match(messages[1].content[0].text,stage===1 ? /解析暂时不可用/ : /确认未完成/)
    assert.doesNotMatch(messages[1].content[0].text,/not-accepted/)
  }
})
