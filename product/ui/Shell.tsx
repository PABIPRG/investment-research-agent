import { HomeEntry } from './shell/home-entry.js'
import type { DshUiContext } from './dsh-face.js'
import { renameHistorySession } from './history.js'
import { installEvidencePane } from './dsh/EvidencePane.js'
import { Conversation } from './shell/Conversation.js'
import './shell/Dsh.module.css'
import './shared/Focus.module.css'
import { EnvironmentNotice } from './shell/EnvironmentNotice.js'
import { TurnFailure, TurnProcess } from './shell/TurnFailure.js'
import { NavigationPositionSetting } from './shell/NavigationPositionSetting.js'
import { ProductRoot } from './shell/ProductRoot.js'
import { mountDshComposer } from './dsh/native-composer.js'
export function installShell(ctx: DshUiContext, agentPreset = 'huohuo') {
  const preview = installEvidencePane(ctx)
  const homeEntry = new HomeEntry(!window.location.hash)
  if (homeEntry.getSnapshot() === 'waiting') ctx.layout.selectPanel(null)
  ctx.slots.inject('settings.general.item', () =>
    ctx.slots.register(
      { name: 'settings.general.item', id: 'huohuo-navigation-position', order: 12 },
      NavigationPositionSetting,
    ),
  )
  for (const [key, component] of [
    ['turn-error', TurnFailure],
    ['turn-process', TurnProcess],
  ] as const) {
    ctx.slots.inject('conversation.chat.node', () =>
      ctx.slots.register({ name: 'conversation.chat.node', key, priority: -100 }, component as any),
    )
  }
  ctx.slots.inject('settings.models.footer', () =>
    ctx.slots.register(
      { name: 'settings.models.footer', id: 'huohuo-environment' },
      EnvironmentNotice,
    ),
  )
  const actions = () => ({
    agentPreset,
    preview,
    homeEntry,
    home: async (sessionId?: string) => {
      const items = ctx.workspaces.list.getSnapshot().items
      const workspace =
        items.find((item) => sessionId && item.sessionIds.includes(sessionId)) ?? items[0]
      if (workspace)
        await ctx.uiWorkspace.openWorkspace(workspace.workspaceId, undefined, { agentPreset })
    },
    chooseWorkspace: async (path: string) => {
      const workspace = await ctx.workspaces.create({ path })
      ctx.uiWorkspace.startSession(workspace.workspaceId, { agentPreset })
    },
    mountComposer: (root: HTMLElement) => mountDshComposer(root, ctx.locale.bind('conversation')),
    start: async () => {
      homeEntry.cancel()
      const workspace = ctx.workspaces.list.getSnapshot().items.length
        ? undefined
        : await ctx.workspaces.initializeDefault(AbortSignal.timeout(10000))
      ctx.uiWorkspace.startSession(workspace?.workspaceId, { agentPreset })
    },
    openHistory: (id: string) => {
      homeEntry.cancel()
      ctx.uiWorkspace.openSession(id)
    },
    renameHistory: (id: string, draft: string) => renameHistorySession(ctx.sessions, id, draft),
    select: (id: string | null) => {
      homeEntry.cancel()
      ctx.layout.selectPanel(id)
    },
    reconnect: () => ctx.connection.reconnect(),
    hooks: { connectionState: ctx.connection.state },
  })
  ctx.effect(() => {
    document.documentElement.dataset.huohuoUi = '1.4-r1'
    return () => {
      delete document.documentElement.dataset.huohuoUi
    }
  }, '火火布局适配')
  ctx.slots.inject('sidebar', () =>
    ctx.slots.register(
      {
        name: 'sidebar',
        priority: -100,
        children: { 'sidebar.settings': { kind: 'single', scope: 'root' } },
        inject: actions,
      },
      ProductRoot as any,
    ),
  )
  ctx.slots.inject('main.conversation', () =>
    ctx.slots.register(
      { name: 'main.conversation', priority: -100, inject: actions },
      Conversation as any,
    ),
  )
  ctx.effect(
    () =>
      ctx.inputTriggers.registerSource({
        trigger: '/',
        name: 'huohuo-command-boundary',
        candidates: async () => [],
        onPick: () => undefined,
        matchEnter: async (_session, line) => {
          if (/^\/(?:permission|权限|model|模型|plan|计划)(?:\s|$)/i.test(line.trim()))
            throw new Error('火火已使用固定研究模式；模型配置请前往设置。')
          return undefined
        },
      }),
    '火火输入边界',
  )
}
