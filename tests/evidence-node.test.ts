import test from 'node:test'
import assert from 'node:assert/strict'
import { evidenceNode } from '../product/ui/dsh/evidence-node.js'

test('运行中出处投影跟随本轮尾部，结束后交还原生尾部，不阻断消息分支', () => {
  const turn = { turn: 2, status: 'open' }
  const context: any = { key: 'evidence:2', id: '2', matches: [
    { event: { type: 'tool/result', seq: 4, data: { meta: [{ href: '/saved' }] } }, location: { kind: 'step', turn } },
    { event: { type: 'assistant/live-chunk', seq: 5.5, data: {} }, location: { kind: 'step', turn } },
  ] }
  const live = evidenceNode.buildViewNode!(context) as any
  assert.equal(live.data.seq, 4, '读取已有持久事件，不把暂态序号发给后端')
  assert.ok(live.anchorSeq > 5.5)
  assert.equal(live.data.turn, 2)
  assert.equal(live.groupTree, 'turn', '出处不随执行过程一起折叠')
  turn.status = 'closed'
  assert.equal((evidenceNode.buildViewNode!(context) as any).visibility, 'hidden')
  turn.status = 'open'
  context.matches[0].event.data.meta = []
  assert.equal(evidenceNode.buildViewNode!(context), null)
})
