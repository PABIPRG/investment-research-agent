import test from 'node:test'
import assert from 'node:assert/strict'
import { conversationFeedback } from '../product/ui/shell/conversation-feedback.js'

test('首条消息有本地回显就离开首页，区分提交、等待首轮和真正运行', () => {
  const first = { blank: true, pendingSubmissions: [{ placement: 'transcript' as const }] }
  assert.deepEqual(conversationFeedback(first), { blank: false, phase: 'sending' })
  assert.equal(
    conversationFeedback({ ...first, blank: false, awaitingFirstTurn: true }).phase,
    'waiting',
  )
  assert.deepEqual(conversationFeedback({ blank: false, awaitingFirstTurn: true }), {
    blank: false,
    phase: 'waiting',
  })
  assert.deepEqual(conversationFeedback(first, { running: true }), {
    blank: false,
    phase: 'running',
  })
  assert.deepEqual(conversationFeedback({ blank: false, running: true }), {
    blank: false,
    phase: 'running',
  })
  assert.equal(conversationFeedback({ blank: false }).phase, undefined)
})

test('首发失败、草稿、空会话、等待用户确认和排队消息不会误报模型运行', () => {
  assert.deepEqual(
    conversationFeedback({
      blank: true,
      awaitingFirstTurn: true,
      promptError: { op: 'send' },
    }),
    { blank: true, phase: undefined },
  )
  assert.deepEqual(conversationFeedback({ blank: true }), { blank: true, phase: undefined })
  assert.equal(
    conversationFeedback(
      { blank: false },
      {
        running: true,
        pendingInteraction: { kind: 'question' },
      },
    ).phase,
    undefined,
  )
  assert.equal(
    conversationFeedback({
      blank: false,
      pendingSubmissions: [{ placement: 'queued' }],
    }).phase,
    undefined,
  )
  assert.equal(
    conversationFeedback({
      blank: false,
      pendingSubmissions: [{ placement: 'transcript' }],
    }).phase,
    'sending',
  )
})
