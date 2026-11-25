import test from 'node:test'
import assert from 'node:assert/strict'
import { createTurnReferenceResolver } from '../product/chat/mandate-reference.js'
import { referenceMention } from '../product/mandate-reference.js'
const id = 'MND_' + 'a'.repeat(32)
const text = referenceMention('航天电子', { mandate: id, revision: 1 })
const item = {
  mandate: { mandate_id: id, current_revision: 1, status: 'tracking' },
  revision: { goal: '核对资料', scope: {} },
  executions: [],
}
test('同一回合多步共享只读快照，新回合重新读取', async () => {
  const resolve = createTurnReferenceResolver(),
    signal = new AbortController().signal
  let reads = 0
  const load = async () => {
    reads++
    return item
  }
  const a = await resolve(signal, 'message-1', text, load)
  assert.equal(await resolve(signal, 'message-1', text, load), a)
  assert.equal(reads, 1)
  await resolve(new AbortController().signal, 'message-1', text, load)
  assert.equal(reads, 2)
  await resolve(signal, 'message-2', text, load)
  assert.equal(reads, 3)
})
test('失败不缓存为快照，普通消息不读取委托', async () => {
  const resolve = createTurnReferenceResolver(),
    signal = new AbortController().signal
  await assert.rejects(
    resolve(signal, 'm', text, async () => {
      throw Error('offline')
    }),
  )
  const value = await resolve(signal, 'm', text, async () => item)
  assert.ok(value.includes('核对资料'))
  assert.equal(
    await resolve(signal, 'plain', '普通问题', async () => {
      throw Error('不应读取')
    }),
    '普通问题',
  )
})
