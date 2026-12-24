import test from 'node:test'
import assert from 'node:assert/strict'
import {confirmationQuestions,choicesFromAnswer,createEntityConfirmationTool,nativeEntityQuestion} from '../product/chat/entity-tools.js'
import {legacyEntityQuestionType,questionEntityTypes} from '../product/ui/dsh/entity-questions.js'
import {parseEntityQuestionId,entityQuestionId} from '../product/entities/presentation.js'
const candidate={entity_id:'SEC:CN:A:002518',entity_type_code:'ENTITY_01_01',canonical_name:'科士达'}
const snapshot={mentions:[{mention_id:'m1',raw_text:'科士达',candidates:[candidate]}]}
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
