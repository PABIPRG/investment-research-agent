import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { historyRows, renameHistorySession, type ChatSummary } from '../product/ui/history.js'
import type { DshUiContext } from '../product/ui/dsh-face.js'

test('历史不泄漏目录、归档、后台子代理或未选中的空会话，分支对话保留', () => {
  const make = (id: string, extra = {}): ChatSummary => ({ id, blank: false, running: false, updatedAt: 1, projectionValues: { agentPreset: 'huohuo' }, ...extra })
  const rows = [make('old', { title: '旧对话' }), make('fork', { parentId: 'old', updatedAt: 4 }),
    make('sub', { origin: 'subagent' }), make('worker', { projectionValues: {} }), make('foreign', { projectionValues: { agentPreset: 'standard' } }),
    make('archived'), make('blank', { blank: true }), make('current', { blank: true, updatedAt: 5 })]
  assert.deepEqual(historyRows({ ids: rows.map(x => x.id), byId: Object.fromEntries(rows.map(x => [x.id, x])), phase: 'ready' }, ['archived'], 'current').map(x => [x.id, x.label]),
    [['current', '新对话'], ['fork', '未命名对话'], ['old', '旧对话']])
})

test('等待会话与归档两个基线，避免归档记录短暂进入列表', () => {
  const row: ChatSummary = { id: 'private-archive', title: '已归档', blank: false, running: false, updatedAt: 1, projectionValues: { agentPreset: 'huohuo' } }
  const catalog = { ids: [row.id], byId: { [row.id]: row }, phase: 'ready' as const }
  assert.deepEqual(historyRows(catalog, [], undefined, false), [])
  assert.deepEqual(historyRows({ ...catalog, phase: 'pending' }, [], undefined, true), [])
  assert.deepEqual(historyRows(catalog, [row.id], undefined, true), [])
})


test('插件历史使用当前装配预设，继续隔离后台、归档与其他预设', () => {
  const make = (id: string, extra = {}): ChatSummary => ({ id, blank: false, running: false, updatedAt: 1, projectionValues: { agentPreset: 'huohuo-dsh' }, ...extra })
  const rows = [make('plugin'), make('sub', { origin: 'subagent' }), make('archived'), make('legacy', { projectionValues: { agentPreset: 'huohuo' } }), make('worker', { projectionValues: { agentPreset: 'huohuo-worker' } })]
  const list = { ids: rows.map(x => x.id), byId: Object.fromEntries(rows.map(x => [x.id, x])), phase: 'ready' as const }
  assert.deepEqual(historyRows(list, ['archived'], undefined, true, 'huohuo-dsh').map(x => x.id), ['plugin'])
  assert.deepEqual(historyRows(list, [], undefined, true).map(x => x.id), ['legacy'])
  assert.deepEqual(historyRows(list, [], undefined, false, 'huohuo-dsh'), [])
})

test('改名只借用目标会话，在宿主接受前等待，同名确认也交给 DSH 固定标题', async () => {
  const calls: string[] = []
  let accept!: () => void
  const ack = new Promise<void>((resolve) => {
    accept = resolve
  })
  const sessions: Pick<DshUiContext['sessions'], 'using'> = {
    async using(id, options, operation) {
      calls.push(id, options.source)
      try {
        return await operation({
          binding: {
            session: {
              async rename(title) {
                calls.push(title)
                await ack
                return { ok: true, value: { title: '原自动标题', seq: SessionSeq(23) } }
              },
            },
          },
        })
      } finally {
        calls.push('released')
      }
    },
  }
  const pending = renameHistorySession(sessions, 'inactive', '  原自动标题  ')
  await Promise.resolve()
  assert.deepEqual(calls, ['inactive', 'workspaceOperation', '原自动标题'])
  accept()
  assert.equal(await pending, null)
  assert.deepEqual(calls, ['inactive', 'workspaceOperation', '原自动标题', 'released'])
})

test('空白标题不发请求，宿主拒绝与连接失败不当作保存成功，无自动重试', async () => {
  const id = SessionId('active')
  const errors = [
    new RemoteError('session/title-invalid', 'invalid', { sessionId: id }),
    new RemoteError('remote-access/denied', 'denied', {
      action: 'session/rename',
      reason: 'no-allow',
    }),
    new RemoteError('gateway/internal', 'private details', {}),
  ]
  let attempts = 0
  const sessions: Pick<DshUiContext['sessions'], 'using'> = {
    async using(_id, _options, operation) {
      const error = errors[attempts++]
      if (!error) throw new Error('session no longer retained')
      return operation({ binding: { session: { rename: async () => ({ ok: false, error }) } } })
    },
  }
  assert.equal(await renameHistorySession(sessions, id, '  \t '), 'history.invalidTitle')
  assert.equal(attempts, 0)
  assert.equal(await renameHistorySession(sessions, id, '\u200b'), 'history.invalidTitle')
  assert.equal(await renameHistorySession(sessions, id, '会话名称'), 'history.renameDenied')
  assert.equal(await renameHistorySession(sessions, id, '会话名称'), 'history.renameFailed')
  assert.equal(await renameHistorySession(sessions, id, '会话名称'), 'history.renameFailed')
  assert.equal(attempts, 4)
})
