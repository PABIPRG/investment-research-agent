import test from 'node:test'
import assert from 'node:assert/strict'
import {
  historyEntries,
  historyPage,
  historyReceipts,
} from '../product/ui/activity/history-model.js'
import type { Change } from '../product/ui/activity/dashboard-model.js'
import type { ConversationRow } from '../product/ui/activity/conversation-model.js'
const change = (id: string, at?: number, kind: 'research' | 'reminder' = 'research') =>
  ({
    id,
    at,
    kind,
    title: id,
    source: '',
    name: '',
    summary: '',
    mandateId: id,
    decisionId: id,
    records: [{ decision_id: id, mandate_id: id, channel: 'app', status: 'delivered' }],
  }) as Change
const conversation = (id: string, updatedAt?: number) =>
  ({
    id,
    updatedAt,
    rootId: id,
    rootLabel: id,
    label: id,
    kind: 'conversation',
    state: 'idle',
  }) as ConversationRow
test('历史统一排序时将对话毫秒换成秒，保留未知时间及同名独立记录', () => {
  const rows = historyEntries(
    [change('same', 100), change('unknown')],
    [conversation('same', 110000)],
    'all',
  )
  assert.deepEqual(
    rows.map((r) => r.id),
    ['conversation:same', 'change:same', 'change:unknown'],
  )
  assert.equal(rows.at(-1)?.at, undefined)
})
test('四类筛选只改变展示，当前未运行对话不冒充研究结果或已完成', () => {
  const changes = [change('r', 100), change('n', 90, 'reminder')],
    chats = [conversation('c', 80000)]
  assert.equal(historyEntries(changes, chats, 'research').length, 1)
  assert.equal(historyEntries(changes, chats, 'reminder')[0].row.id, 'n')
  const only = historyEntries(changes, chats, 'conversation')
  assert.equal(only.length, 1)
  assert.equal(only[0].kind, 'conversation')
  assert.equal(chats[0].state, 'idle')
})
test('历史每页最多五条，换页替换而非追加；筛选后越界页收敛到有效页', () => {
  const rows = Array.from({ length: 12 }, (_, i) => i)
  assert.deepEqual(historyPage(rows, 0).rows, [0, 1, 2, 3, 4])
  assert.deepEqual(historyPage(rows, 1).rows, [5, 6, 7, 8, 9])
  assert.deepEqual(historyPage(rows, 99), { rows: [10, 11], page: 2, pages: 3, total: 12 })
  assert.equal(historyPage(rows.slice(0, 3), 2).page, 0)
  assert.deepEqual(historyPage([], 0), { rows: [], page: 0, pages: 1, total: 0 })
})
test('只有当前历史页的提醒回执进入已查看集合，隐藏页和对话不被误标', () => {
  const all = historyEntries(
    Array.from({ length: 8 }, (_, i) => change(String(i), 100 - i)),
    [conversation('c', 200000)],
    'all',
  )
  const first = historyPage(all, 0),
    second = historyPage(all, 1)
  assert.equal(historyReceipts(first.rows).length, 4)
  assert.equal(historyReceipts(second.rows).length, 4)
  assert.ok(
    !historyReceipts(first.rows).some((r) =>
      historyReceipts(second.rows).some((s) => s.decision_id === r.decision_id),
    ),
  )
})
