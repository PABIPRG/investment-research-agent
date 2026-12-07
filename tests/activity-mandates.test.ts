import test from 'node:test'
import assert from 'node:assert/strict'
import {
  loadActivityMandates,
  loadMoreActivity,
  activityItems,
  hasMoreActivity,
  hasMoreRecentActivity,
} from '../product/ui/activity/read-mandates.js'
import type { MandateView } from '../product/ui/mandates/model.js'

test('动态组合有界摘要和轻量研究页，保留进度与更早记录，不回退到完整列表', async () => {
  const original = globalThis.fetch
  const calls: string[] = []
  const id = 'MND_' + 'a'.repeat(32)
  const pending = { execution_id: 'running', status: 'running', result: null }
  const item = { mandate: { mandate_id: id }, executions: [pending] } as MandateView
  try {
    globalThis.fetch = async (input) => {
      const path = String(input)
      calls.push(path)
      if (path === 'api/huohuo/mandate-summaries') return Response.json({ items: [item], next_cursor: null })
      const params = new URL(path, 'http://localhost').searchParams
      assert.equal(params.get('section'), 'activity')
      assert.equal(params.get('id'), id)
      return Response.json(params.has('after')
        ? { executions: [{ execution_id: 'older', status: 'failed', updated_at: 1, result: { error: '来源不足' } }], next_cursor: null }
        : { executions: [{ execution_id: 'new', status: 'succeeded', updated_at: 2, result: { summary: '已保存' } }], next_cursor: 'new' })
    }
    const first = await loadActivityMandates(new AbortController().signal)
    assert.equal(hasMoreActivity(first), true)
    assert.equal(activityItems(first)[0].executions[0].status, 'running')
    assert.equal(activityItems(first)[0].activity_executions?.[0].result?.summary, '已保存')
    const next = await loadMoreActivity(first, new AbortController().signal)
    assert.equal(hasMoreActivity(next), false)
    assert.equal(next.expanded, true)
    assert.deepEqual(activityItems(next)[0].activity_executions?.map(e => e.execution_id), ['new', 'older'])
    assert.equal(activityItems(first)[0].activity_executions?.length, 1)
    assert.ok(calls.every(path => !/^api\/huohuo\/mandates(?:\?|$)/.test(path)))
  } finally { globalThis.fetch = original }
})

test('动态分批查询限制并发；失败保持拒绝而不改查完整历史', async () => {
  const original = globalThis.fetch
  let active = 0, maximum = 0
  try {
    globalThis.fetch = async (input) => {
      if (String(input) === 'api/huohuo/mandate-summaries') return Response.json({
        items: Array.from({ length: 9 }, (_, i) => ({ mandate: { mandate_id: 'MND_' + String(i).repeat(32) } })), next_cursor: null,
      })
      active++; maximum = Math.max(maximum, active)
      await new Promise(resolve => setTimeout(resolve, 5))
      active--
      return Response.json({ executions: [], next_cursor: null })
    }
    await loadActivityMandates(new AbortController().signal)
    assert.ok(maximum > 1 && maximum <= 4)
    globalThis.fetch = async () => Response.json({ detail: 'unavailable' }, { status: 503 })
    await assert.rejects(loadActivityMandates(new AbortController().signal), /暂时/)
  } finally { globalThis.fetch = original }
})

test('hasMoreRecentActivity 仅在最新 48 小时窗口内仍有游标时返回真', () => {
  const now = 1_700_000_000
  const base = { items: [], expanded: false }
  assert.equal(hasMoreRecentActivity(undefined, now), false)
  assert.equal(
    hasMoreRecentActivity(
      {
        ...base,
        pages: {
          m1: {
            next_cursor: 'e5',
            executions: [
              { execution_id: 'e5', status: 'succeeded', created_at: now - 3600, updated_at: now - 3600, result: null },
            ],
          },
        },
      },
      now,
    ),
    true,
  )
  assert.equal(
    hasMoreRecentActivity(
      {
        ...base,
        pages: {
          m1: {
            next_cursor: 'e5',
            executions: [
              {
                execution_id: 'e5',
                status: 'succeeded',
                created_at: now - 50 * 3600,
                updated_at: now - 50 * 3600,
                result: null,
              },
            ],
          },
        },
      },
      now,
    ),
    false,
  )
  assert.equal(
    hasMoreRecentActivity(
      {
        ...base,
        pages: {
          m1: {
            next_cursor: null,
            executions: [
              { execution_id: 'e1', status: 'succeeded', created_at: now - 60, updated_at: now - 60, result: null },
            ],
          },
        },
      },
      now,
    ),
    false,
  )
  assert.equal(
    hasMoreRecentActivity(
      {
        ...base,
        pages: { m1: { next_cursor: 'e0', executions: [] } },
      },
      now,
    ),
    true,
  )
})
