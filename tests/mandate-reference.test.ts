import { prepareMandateReferences } from '../product/chat/mandate-reference.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { referenceUri, parseReference, referenceMention, parseMentions, referenceSnapshot } from '../product/mandate-reference.js'
const id = 'MND_' + 'a'.repeat(32), execution = '12345678-1234-1234-1234-123456789012'
const target = { mandate: id, revision: 2, execution }
test('委托引用保留稳定身份与本次执行，不从标题重建身份', () => {
  assert.deepEqual(parseReference(referenceUri(target)), target)
  assert.deepEqual(parseMentions(referenceMention('航天电子·盘前资料', target)).map(r => r.target), [target])
  assert.equal(parseReference('https://evil.test/?mandate=' + id), null)
  assert.equal(parseReference(referenceUri(target) + '&revision=3'), null)
})
test('引用标题不能注入标记或换行，不允许无效执行与未知参数', () => {
  const mention = referenceMention('公司](恶意)\n其他', target)
  assert.equal(parseMentions(mention).length, 1)
  assert.ok(!mention.includes('\n'))
  assert.equal(parseReference(referenceUri(target) + '&url=https://evil.test'), null)
  assert.throws(() => referenceUri({ ...target, execution: '../secret' }))
})
test('上下文只取相同委托和执行的正式字段，旧版记录不冒充当前版本', () => {
  const item: any = { mandate: { mandate_id:id, current_revision:3, status:'tracking' }, revision:{goal:'当前目标',scope:{entity_id:'SEC:CN:A:600879'},basis:{},contact_policy:{}}, executions:[{execution_id:execution,mandate_revision:2,status:'failed',result:{summary:'原始说明',error:'outside_brief_window'}}],evidence:[],decisions:[] }
  const result = referenceSnapshot(target, item)
  assert.equal(result.execution?.execution_id, execution)
  assert.equal(result.version_changed, true)
  assert.equal(result.current_revision, 3)
  assert.equal(result.selected_revision, 2)
  assert.ok(!('user_token' in result))
  assert.throws(() => referenceSnapshot(target, { ...item, executions:[] }))
  assert.throws(() => referenceSnapshot(target, { ...item, mandate:{...item.mandate,mandate_id:'MND_'+'b'.repeat(32)} }))
})

test('发送上下文通过正式读取构造；原始说明只作资料且不返回秘密字段', async () => {
 const item:any={mandate:{mandate_id:id,current_revision:2,status:'tracking'},revision:{goal:'目标',scope:{entity_id:'SEC:CN:A:600879',user_token:'never include'}},executions:[{execution_id:execution,mandate_revision:2,status:'failed',result:{error:'保存的失败原因'}}],user_token:'secret'}
 const text=await prepareMandateReferences(referenceMention('目标',target),async()=>item)
 assert.ok(text.includes('保存的失败原因'));assert.ok(text.includes('不授权重试'));assert.ok(!text.includes('user_token'));assert.ok(!text.includes('secret'))
 await assert.rejects(prepareMandateReferences(referenceMention('目标',target),async()=>{throw Error('offline')}))
})

test('超过三项独立委托在读取之前拒绝，相同引用重复不扩大读取', async()=>{
 const text=['a','b','c','d'].map(c=>referenceMention(c,{mandate:'MND_'+c.repeat(32),revision:1})).join(' ')
 let reads=0;await assert.rejects(prepareMandateReferences(text,async()=>{reads++;return {}}),/最多引用三项/);assert.equal(reads,0)
})

test('普通提问不读取委托，历史执行保留自身范围而不借用当前范围',async()=>{
 assert.equal(await prepareMandateReferences('普通问题',async()=>{throw Error('不应读取')}),'普通问题')
 const item:any={mandate:{mandate_id:id,current_revision:3,status:'tracking'},revision:{goal:'当前盘后',scope:{operation:'market_brief',period:'post'}},executions:[{execution_id:execution,mandate_revision:2,scope:{operation:'market_brief',period:'pre'},status:'failed'}]}
 const row=referenceSnapshot(target,item);assert.equal(row.current_scope?.period,'post');assert.equal(row.execution?.scope?.period,'pre')
})

test('委托引用只带入所选执行和约定版本的已保存价格快照', () => {
  const old = { revision: 2, security: '600519.SH', price: 1399, state: 'met' }
  const current = { revision: 3, security: '600519.SH', price: 1450, state: 'unmet' }
  const item = {
    mandate: { mandate_id: id, current_revision: 3, status: 'tracking' },
    executions: [{ execution_id: execution, mandate_revision: 2 }],
    results: [
      { structured_result: { execution_id: execution, price_snapshot: current } },
      { structured_result: { execution_id: execution, price_snapshot: old } },
    ],
  }
  assert.deepEqual(referenceSnapshot(target, item).execution?.price_snapshot, old)
  assert.equal(referenceSnapshot(target, { ...item, results: [] }).execution?.price_snapshot, undefined)
})
