import test from 'node:test'
import assert from 'node:assert/strict'
import { createMandateTools } from '../product/chat/mandate-tools.js'
const ref = { mandateId: 'MND_' + 'a'.repeat(32), executionId: '12345678-1234-1234-1234-123456789012' }
test('恢复由既有工具回查并确认，同一调用只确认/写入一次，取消不写入', async () => {
  const fetch = globalThis.fetch
  let asked = 0, written = 0
  const current = { revision: { goal: '合成定时资料交付' }, failure_handling: { recovery_action: 'retry_failed', execution_id: ref.executionId, reason: '合成失败' } }
  const args = { mandate_id: ref.mandateId, execution_id: ref.executionId, action: 'retry_failed', expected_revision: 2, expected_generation: 0 }
  const exec = { agent: { session: { id: 'failure-chat' } }, callId: 'retry', signal: new AbortController().signal } as any
  try {
    globalThis.fetch = async (_url, init) => {
      if (init?.method === 'POST') { written++; assert.equal(JSON.parse(String(init.body)).execution_id, ref.executionId) }
      return Response.json(current)
    }
    const tool = createMandateTools('http://127.0.0.1:18960', 'synthetic', async () => { asked++; return { answers: [{ id: 'business-confirm', selected: ['确认执行'] }] } }).find(t => t.name === 'manage_mandate')!
    const [a,b] = await Promise.all([tool.execute(args,exec),tool.execute(args,exec)])
    assert.deepEqual(a,b); assert.equal(asked,1); assert.equal(written,1)
    const cancel = createMandateTools('http://127.0.0.1:18960', 'synthetic', async () => ({ answers: [] })).find(t => t.name === 'manage_mandate')!
    assert.equal((await cancel.execute(args,exec) as any).saved,false); assert.equal(written,1)
    await assert.rejects(tool.execute({ ...args, execution_id: undefined }, { ...exec, callId: 'invalid' }))
    current.failure_handling.recovery_action = 'retry_baseline'
    const { execution_id, ...baseline } = args
    const response = await tool.execute({ ...baseline, action: 'retry_baseline' }, { ...exec, callId: 'baseline' })
    assert.equal((response as any).ok, true)
    assert.equal(written, 2)
  } finally { globalThis.fetch = fetch }
})
