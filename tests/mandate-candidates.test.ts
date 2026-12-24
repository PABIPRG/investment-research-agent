import test from 'node:test'
import assert from 'node:assert/strict'
import type { MandateCandidate } from '../product/ui/references/types.js'
import { loadMandateCandidates } from '../product/ui/references/candidates.js'

const action = (rows: readonly MandateCandidate[]) => {
  const row = rows[0]
  assert.ok(row.kind === 'action')
  return row
}

test('委托引用可按确认回执中的指数代码查找，即使内部标识和原话不含代码', async (t) => {
  const items = [['沪深300', 'CSI300', '000300'], ['创业板指', 'CHINEXT', '399006']].map(
    ([display_name, id, index_code], i) => ({
      mandate: { mandate_id: 'MND_' + String(i).repeat(32), current_revision: 1, status: 'tracking' },
      display_name,
      revision: { goal: '提醒我', scope: { entity_id: 'INDEX:' + id, operation: 'market_quote' },
        basis: { entity_confirmation: { identifiers: { index_code } } } },
    }),
  )
  t.mock.method(globalThis, 'fetch', async () => Response.json({ items }))
  for (const item of items) {
    const code = item.revision.basis.entity_confirmation.identifiers.index_code
    const rows = await loadMandateCandidates(code, new AbortController().signal)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].kind, 'reference')
    assert.ok(rows[0].label.includes(item.display_name))
  }
})

test('委托选择区分空目录、搜索无结果和加载失败，并提供可执行的下一步', async () => {
  const original = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ items: [] }))
    const empty = await loadMandateCandidates('', new AbortController().signal)
    assert.equal(action(empty).message, '还没有可引用的委托')
    assert.equal(action(empty).action, 'mandates')
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          items: [
            {
              mandate: {
                mandate_id: 'MND_' + 'a'.repeat(32),
                current_revision: 2,
                status: 'tracking',
              },
              revision: {
                goal: '关注财报',
                scope: { entity_id: 'SEC:CN:A:600879', entity_name: '航天电子' },
              },
            },
          ],
        }),
      )
    const missing = await loadMandateCandidates('不存在的对象', new AbortController().signal)
    assert.equal(action(missing).message, '没有找到匹配的委托')
    assert.equal(action(missing).action, 'clear')
    globalThis.fetch = async () => new Response('{}', { status: 503 })
    const error = await loadMandateCandidates('', new AbortController().signal)
    assert.equal(action(error).message, '委托暂时加载不了')
    assert.equal(action(error).action, 'retry')
  } finally {
    globalThis.fetch = original
  }
})

test('取消加载不发布失败候选，名称和代码搜索仍返回正式身份', async () => {
  const original = globalThis.fetch
  try {
    const controller = new AbortController()
    globalThis.fetch = async () => {
      controller.abort()
      throw controller.signal.reason
    }
    await assert.rejects(loadMandateCandidates('', controller.signal), { name: 'AbortError' })
    const requests: string[] = []
    globalThis.fetch = async (url) => {
      requests.push(String(url))
      return new Response(
        JSON.stringify({
          items: [
            {
              mandate: {
                mandate_id: 'MND_' + 'a'.repeat(32),
                current_revision: 2,
                status: 'tracking',
              },
              revision: {
                goal: '关注财报',
                scope: { entity_id: 'SEC:CN:A:600879', entity_name: '航天电子' },
              },
            },
          ],
        }),
      )
    }
    const found = await loadMandateCandidates('600879', new AbortController().signal)
    assert.deepEqual(requests, ['api/huohuo/mandate-summaries'])
    assert.equal(found.length, 1)
    assert.ok(found[0].kind === 'reference')
    assert.ok(found[0].reference?.includes('huohuo-mandate:MND_'))
    assert.ok(found[0].reference?.includes('revision=2'))
  } finally {
    globalThis.fetch = original
  }
})
