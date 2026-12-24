import { installUiLocale, text } from './i18n/runtime.js'
import { ToolEvidence } from './dsh/ToolEvidence.js'
import { installAnswerEvidence } from './dsh/AnswerEvidence.js'
import { researchToolNames } from '../tools/research-tools.js'
import { LoginSection } from './notification-entry/LoginSection.js'
import { installComposerAdapter } from './dsh/composer-adapter.js'
import { mountSelectionPopover } from './selection/SelectionPopover.js'
import { TransferSection } from './transfer/TransferSection.js'
import { DataSourcesSection } from './data-sources/DataSourcesSection.js'
import { installProductNavigation } from './navigation.js'
import { CapabilitiesSection } from './capabilities/CapabilitiesSection.js'
import { StrategyPage } from './strategies/StrategyPage.js'
import { ActivityPage } from './Activity.js'
import type { DshUiContext } from './dsh-face.js'
import { InvestmentPage } from './Investment.js'
import { NotificationsPage } from './Notifications.js'
import { ResearchPage } from './research/ResearchPage.js'
import { installShell } from './Shell.js'
import { BrandMark, BrandName, QueryIcon, brandMetadata } from './shell/Brand.js'
import { DownloadAction } from './deliverables/DownloadAction.js'
import { FileMentions } from './deliverables/FileMentions.js'
declare const __HUOHUO_CSS__: string
const panelId = 'huohuo-research'
export const inject = [
  'slots',
  'layout',
  'uiWorkspace',
  'sidebarRight',
  'sidebarRightTabs',
  'sessions',
  'inputTriggers',
  'uiConversation',
  'conversation',
  'connection',
  'locale',
  'workspaces',
]
export function apply(ctx: DshUiContext, options: { agentPreset?: string } = {}): void {
  try {
    ctx.effect(() => installUiLocale(ctx.locale), '火火通用双语文案')
    installAnswerEvidence(ctx)
    ctx.slots.inject('conversation.chat.turnTail', () =>
      ctx.slots.register(
        { name: 'conversation.chat.turnTail', id: 'huohuo-file-mentions', order: 11 },
        FileMentions,
      ),
    )
    for (const key of [...researchToolNames, 'query_market', 'research_evidence', 'get_mandate']) {
      ctx.slots.inject('tool.call.toolview', () =>
        ctx.slots.register({ name: 'tool.call.toolview', key }, ToolEvidence),
      )
    }
    ctx.slots.inject('deliverables.file.actions', () =>
      ctx.slots.register(
        { name: 'deliverables.file.actions', id: 'huohuo-download', order: 1 },
        DownloadAction,
      ),
    )
    ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        {
          name: 'settings.section',
          id: 'huohuo-login',
          order: 15,
          label: () => text('settings.login'),
        },
        LoginSection as any,
      ),
    )
    installShell(ctx, options.agentPreset)
    installComposerAdapter(ctx, options.agentPreset ?? 'huohuo')
    ctx.effect(mountSelectionPopover, '火火全局划词操作')
    ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        {
          name: 'settings.section',
          id: 'huohuo-transfer',
          order: 14,
          label: () => text('settings.transfer'),
        },
        TransferSection as any,
      ),
    )
    ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        {
          name: 'settings.section',
          id: 'huohuo-data-sources',
          order: 13,
          label: () => text('settings.sources'),
        },
        DataSourcesSection as any,
      ),
    )
    ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        {
          name: 'settings.section',
          id: 'huohuo-capabilities',
          order: 12,
          label: () => text('settings.capabilities'),
          inject: () => ({
            select: (id: string) => ctx.layout.selectPanel(id),
            start: (prompt: string) => {
              ctx.layout.selectPanel(null)
              ctx.uiWorkspace.startSession(undefined, {
                agentPreset: options.agentPreset ?? 'huohuo',
                prompt,
              })
            },
          }),
        },
        CapabilitiesSection as any,
      ),
    )
    const visit = (mandate: string, decision: string, execution?: string) => {
      if (!mandate) {
        ctx.layout.selectPanel('huohuo-evolution')
        return
      }
      sessionStorage.setItem('huohuo-return', JSON.stringify({ mandate, decision, execution }))
      ctx.layout.selectPanel('huohuo-research')
    }
    ctx.slots.inject('main', () =>
      ctx.slots.register(
        {
          name: 'main',
          key: 'huohuo-activity',
          label: () => text('nav.activity'),
          inject: () => ({
            visit,
            allMandates: () => {
              sessionStorage.removeItem('huohuo-return')
              ctx.layout.selectPanel('huohuo-research')
            },
            connectionState: ctx.connection.state,
            openConversation: (id: string) => {
              ctx.layout.selectPanel(null)
              ctx.uiWorkspace.openSession(id)
            },
            refreshConversations: async (ids: string[]) => {
              await ctx.sessions.refresh()
              await Promise.all(ids.map((id) => ctx.sessions.refreshProjections(id)))
            },
          }),
        },
        ActivityPage as any,
      ),
    )
    ctx.slots.inject('main', () =>
      ctx.slots.register(
        { name: 'main', key: 'huohuo-evolution', label: () => text('nav.evolution') },
        StrategyPage,
      ),
    )
    ctx.slots.inject('main', () =>
      ctx.slots.register(
        {
          name: 'main',
          key: 'huohuo-notifications',
          label: () => text('nav.notifications'),
          inject: () => ({
            visit,
          }),
        },
        NotificationsPage,
      ),
    )
    ctx.slots.inject('main', () =>
      ctx.slots.register(
        {
          name: 'main',
          key: 'huohuo-investment',
          label: () => text('nav.investment'),
          inject: () => ({ visit: (mandate: string) => visit(mandate, '') }),
        },
        InvestmentPage,
      ),
    )
    ctx.effect(() => {
      const style = document.createElement('style')
      style.dataset.huohuo = 'query'
      style.textContent = __HUOHUO_CSS__
      document.head.append(style)
      return () => style.remove()
    }, '火火样式')
    ctx.effect(brandMetadata, '火火品牌元数据')
    ctx.slots.inject('sidebar.brand.mark', () =>
      ctx.slots.register({ name: 'sidebar.brand.mark', priority: -100 }, BrandMark),
    )
    ctx.slots.inject('sidebar.brand.name', () =>
      ctx.slots.register({ name: 'sidebar.brand.name', priority: -100 }, BrandName),
    )
    ctx.slots.inject('conversation.hero.brand.mark', () =>
      ctx.slots.register({ name: 'conversation.hero.brand.mark', priority: -100 }, BrandMark),
    )
    ctx.slots.inject('main', () =>
      ctx.slots.register(
        {
          name: 'main',
          key: panelId,
          label: () => text('nav.mandates'),
          inject: () => ({
            goChat: () => {
              ctx.layout.selectPanel(null)
              ctx.uiWorkspace.startSession(undefined, {
                agentPreset: options.agentPreset ?? 'huohuo',
              })
            },
          }),
        },
        ResearchPage,
      ),
    )
    ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register(
        { name: 'sidebar.panellist', id: panelId, order: -100, label: () => text('nav.mandates') },
        QueryIcon,
      ),
    )
    // All target panels must exist before honoring a cold-start product link.
    installProductNavigation(ctx)
  } catch (error) {
    console.error('火火装配失败', error)
    throw error
  }
}
