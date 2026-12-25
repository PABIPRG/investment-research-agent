import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { installAttentionHost } from '../product/ui/attention-host.js'

test('回答撞上进行中的同步后立即补查原会话，保留下一题及其他会话', async (t) => {
  const handlers = new Map<string, Function>()
  const posts: { items: { interaction_id: string }[]; observed: string[] }[] = []
  let release!: () => void, reply!: () => void
  const delay = new Promise<void>((resolve) => {
    release = resolve
  })
  const answer = new Promise<void>((resolve) => {
    reply = resolve
  })
  let reading = true
  const subscriptions: (() => void)[] = []
  const ctx = {
    on: (name: string, fn: Function) => handlers.set(name, fn),
    effect: (run: () => () => void) => subscriptions.push(run()),
    get: () => undefined,
    sessionQuery: {
      listSessions: async () => ['first', 'other'].map((id) => ({ header: { id } })),
      observeSession: async (id: string) => ({
        [Symbol.dispose]() {},
        projections: {
          values: {
            userQuestions: reading
              ? {
                  active:
                    id === 'first'
                      ? [{ callId: 'next', questions: [{ question: '同一标题' }] }]
                      : [],
                }
              : undefined,
          },
        },
      }),
    },
  }
  t.after(() => {
    release()
    for (const stop of subscriptions) stop()
  })
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    if (init.method === 'POST') {
      const data = JSON.parse(String(init.body))
      posts.push(data)
      if (data.items.some((item: any) => item.interaction_id === 'first-question')) await delay
    }
    return Response.json({ items: [] })
  })
  installAttentionHost(ctx as any, async () => ({ api: 'http://127.0.0.1:1', token: 'fixture' }))
  await setImmediate()
  const request = (callId: string) =>
    handlers.get('user-questions/request')!(
      { agent: { id: 'first' }, wait: { callId }, questions: [{ question: '同一标题' }] },
      () => answer,
    )
  const pending = request('first-question')
  await setImmediate()
  assert.ok(posts.at(-1)?.items.some((row) => row.interaction_id === 'first-question'))
  reply()
  await pending
  release()
  await setImmediate()
  assert.deepEqual(
    posts.at(-1)?.items.map((row) => row.interaction_id),
    ['next'],
  )
  assert.deepEqual(posts.at(-1)?.observed, ['first'])
  reading = false
  const count = posts.length
  await request('unreadable')
  await setImmediate()
  assert.ok(posts.slice(count).every((post) => !post.observed.includes('first')))
})
