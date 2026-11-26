import test from 'node:test'
import assert from 'node:assert/strict'
import { resultFromActivity, runtimeEnvironment } from '../distribution/worker.js'
import type { Instance } from '../distribution/instance.js'

const success = { status: 'succeeded', execution_id: 'job', evidence_ids: ['real-evidence'] }
const message = (turn = 1, interrupted = false) => ({ type: 'assistant/message', data: { turn, interrupted, message: { content: [{ type: 'text', text: JSON.stringify(success) }] } } })
const end = (kind: string, turn = 1) => ({ type: 'turn/end', data: { turn, reason: { kind } } })
test('完成的同一 turn 才能接受结果', () => assert.deepEqual(resultFromActivity([message(), end('completed')]), success))
test('完整单个JSON代码块只移除展示包装，不接受额外文字或损坏JSON', () => {
  const activity = (text: string) => [{ type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text }] } } }, end('completed')]
  for (const fence of ['json', '']) assert.deepEqual(resultFromActivity(activity('```' + fence + '\n' + JSON.stringify(success) + '\n```')), success)
  for (const text of ['说明\n```json\n' + JSON.stringify(success) + '\n```', '```json\n{\n```', '```json\n' + JSON.stringify(success), '```json\n{}\n```\n```json\n{}\n```'])
    assert.equal((resultFromActivity(activity(text)) as any).status, 'failed')
})
test('合法成功 JSON 不能掩盖截断、中断、失败或缺少终止事件', () => {
  for (const kind of ['max-tokens', 'aborted', 'error', 'interrupted']) {
    assert.equal((resultFromActivity([message(), end(kind)]) as any).status, 'failed')
  }
  assert.equal((resultFromActivity([message()]) as any).status, 'failed')
  assert.equal((resultFromActivity([message(1, true), end('completed')]) as any).status, 'failed')
  assert.equal((resultFromActivity([message(1), end('completed', 2)]) as any).status, 'failed')
})
test('运行时不继承未列入白名单的父环境', () => {
  process.env.HUOHUO_TEST_SECRET = 'do-not-inherit'
  try { assert.equal(runtimeEnvironment({ dsh_home: '/tmp/test' } as Instance).HUOHUO_TEST_SECRET, undefined) }
  finally { delete process.env.HUOHUO_TEST_SECRET }
})


test('Windows系统路径可进入DSH运行时，任意凭据仍不透传', () => {
  const previous=process.env.SystemRoot
  try {
    process.env.SystemRoot='C:\\Windows'
    assert.equal(runtimeEnvironment({dsh_home:'/tmp/test'} as Instance).SystemRoot,'C:\\Windows')
  } finally { if(previous===undefined)delete process.env.SystemRoot;else process.env.SystemRoot=previous }
})

test('模型错误仅使用已知代码和固定公开说明，不泄漏服务商原始文本', () => {
  const known=resultFromActivity([{type:'turn/end',data:{turn:1,reason:{kind:'error',error:{code:'RATE_LIMIT',message:'private-key'}}}}]) as any
  assert.equal(known.status,'failed');assert.match(known.error,/RATE_LIMIT/);assert.ok(!known.error.includes('private-key'))
  const unknown=resultFromActivity([{type:'turn/end',data:{turn:1,reason:{kind:'error',error:{code:'__proto__',message:'private-key'}}}}]) as any
  assert.equal(unknown.error,'研究活动未完整结束：error')
})

test('initialization model failures have stable actionable codes without raw text', async () => {
  const {modelFailureResult}=await import('../distribution/model-failure.js')
  const failure=modelFailureResult({code:'NO_ADAPTER',message:'FAKE_SECRET_DO_NOT_FORWARD'})!
  assert.equal(failure.failure_code,'model_configuration');assert.match(failure.error,/设置 → 模型/)
  assert.ok(!failure.error.includes('FAKE_SECRET'));assert.equal(modelFailureResult(Error('NO_ADAPTER')),undefined)
  assert.equal(modelFailureResult({code:'__proto__'}),undefined)
  assert.equal(modelFailureResult({code:'RATE_LIMIT'})!.failure_code,'model_call_failed')
})
