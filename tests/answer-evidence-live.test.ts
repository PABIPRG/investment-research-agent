import test from 'node:test'
import assert from 'node:assert/strict'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { createAnswerEvidence } from '../product/ui/answer-evidence-host.js'
import { answerEvidencePath, evidenceHref } from '../product/source-evidence.js'

const session = 'live-test'
const origin = 'http://127.0.0.1:3196'
const ids = ['a'.repeat(64), 'b'.repeat(64)]
const event = (type: string, seq: number, data: object) =>
  ({ type, seq, surfaceOp: 'append', data } as unknown as SessionEvent)
const result = (seq: number, id: string, turn = 1) => event('tool/result', seq, {
  turn, message: {}, meta: [{ href: evidenceHref({ session }, id) }],
})

test('运行中聚合已返回的证据，保留正文精确引用与未引用查询；不混入其他轮次', async (t) => {
  t.mock.method(globalThis, 'fetch', async (_input: string | URL | Request, init?: RequestInit) => {
    const { evidence_id } = JSON.parse(String(init?.body))
    return Response.json({ result: { evidence_id, status: 'ok', data: { records: [
      { 标题: evidence_id === ids[0] ? '第一条快讯' : '第二条快讯' },
    ] } }, context: { tool_id: 'market_news_lookup' } })
  })
  const message = event('assistant/message', 4, { turn: 1, message: { content: [
    { type: 'text', text: `结论[来源](${evidenceHref({ session }, ids[0], '/records/0')})` },
  ] } })
  let target = result(3, ids[1])
  const events = [result(1, 'c'.repeat(64), 0), result(2, ids[0]), target, message]
  const view = createAnswerEvidence(origin, 'private-token', async () => ({ target, events: events.filter(e => e.seq <= target.seq) }))
  const open = async () => (await view(new Request(`${origin}${answerEvidencePath}?session=${session}&seq=${target.seq}`))).json()
  assert.deepEqual(await open(), { cited: [], queried: ids.map(id => ({
    href: evidenceHref({ session }, id), label: '市场快讯', origin: 'external',
  })) })
  target = event('turn/end', 5, { turn: 1 })
  const final = await open()
  assert.equal(final.cited[0].label, '第一条快讯')
  assert.equal(final.cited[0].href, evidenceHref({ session }, ids[0], '/records/0'))
  assert.deepEqual(final.queried, [{ href: evidenceHref({ session }, ids[1]), label: '市场快讯', origin: 'external' }])
})
