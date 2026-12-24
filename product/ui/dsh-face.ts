import type { InputTriggerSource } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { ISession } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ComponentType, ReactNode } from 'react'
import type { ChatList } from './history.js'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'

type Selector<S> = <T>(select: (state: S) => T) => T
export interface ChatRuntime {
  sessionId?: string
  useSession: Selector<{ openState: string; blank: boolean } | undefined>
  useInput: Selector<
    | {
        draft: string
        phase?: string
        draftRev?: number
        occurrences?: readonly { ref: string; offset?: number; length?: number }[]
      }
    | undefined
  >
  useSessionStatus: Selector<
    ReadonlyMap<string, { running?: boolean; pendingInteraction?: unknown }>
  >
  useTrajectory: Selector<{
    eventNodes: readonly unknown[]
    requests: readonly unknown[]
    partial: unknown | null
    runningCalls: readonly unknown[]
    systemPrompts?: readonly unknown[]
  }>
  inputActions: {
    setDraft(text: string): void
    submit(): void
    captureInsertion?(): { start: number; end: number; draftRev: number }
    insertText?(text: string, span: { start: number; end: number; draftRev: number }): boolean
  }
  useSessions: Selector<ChatList>
  useWorkspaces: Selector<{
    archivedSessionIds: readonly string[]
    items: readonly { workspaceId: string }[]
    phase: 'pending' | 'ready'
    state: string
  }>
  usePanelInfo: Selector<{ activePanelId: string | null }>
  useConnectionState: Selector<'connected' | 'disconnected' | 'connecting' | undefined>
  renderSlot: (
    name: string,
    props: object,
    options?: { entryKey?: string; only?: string },
  ) => ReactNode
  renderFactorySlot: (
    name: string,
    props: object,
    options?: { slots: Record<string, ComponentType<any>> },
  ) => ReactNode
}

/** Narrow adapter to the published rc2 slot API. Its private type-only packages
 * are not published at rc2; real Loader/browser assembly verifies this face. */
export interface DshUiContext {
  sidebarRight: Pick<
    Context['sidebarRight'],
    'mounted' | 'openTabs' | 'closeIn' | 'registerCloseHandler' | 'openTab'
  >
  sidebarRightTabs: Pick<Context['sidebarRightTabs'], 'register'>
  locale: import('./i18n/runtime.js').UiLocaleRuntime
  conversation: {
    input: {
      for(ctx: unknown): {
        focus(): void
        insertReference(
          reference: {
            source: string
            ref: string
            label: string
            clipboardText: string
            appearance?: 'file'
          },
          span: { start: number; end: number; draftRev: number },
        ): boolean
      }
    }
  }
  uiConversation: {
    userText?: { register(rule: unknown): () => void }
    events: {
      register(
        rule: import('@deepseek-ai/dsh-client-ui-conversation/client').ConversationNodeDefinition,
      ): () => void
    }
  }
  slots: {
    inject(name: string, install: () => () => void): void
    register<P extends object>(
      options: {
        name: string
        key?: string
        id?: string
        order?: number
        priority?: number
        label?: string | (() => string)
        children?: Record<string, { kind: string; scope: string }>
        inject?: (sessionId: string) => P
      },
      component: ComponentType<P>,
    ): () => void
  }
  layout: {
    selectPanel(id: string | null): void
    toggleSidebar(): void
    openRightbar(track: boolean, fullscreen: boolean): void
    closeRightbar(): void
  }
  workspaces: {
    list: {
      getSnapshot(): { items: readonly { workspaceId: string; sessionIds: readonly string[] }[] }
    }
    initializeDefault(signal?: AbortSignal): Promise<{ workspaceId: string } | undefined>
    create(input: { path: string }): Promise<{ workspaceId: string }>
  }
  uiWorkspace: {
    pickDirectory(): Promise<string | null>
    openWorkspace(
      id: string,
      beforeOpen?: (sessionId: string) => void,
      options?: { agentPreset: string },
    ): Promise<void>
    openSession(id: string): void
    startSession(
      id?: string,
      options?: { agentPreset: string; prompt?: string; clearPreviousDraft?: boolean },
    ): void
  }
  sessions: {
    binding(id: string): { ctx: unknown } | undefined
    using<T>(
      id: string,
      options: { source: 'workspaceOperation' },
      operation: (reference: { binding: { session: Pick<ISession, 'rename'> } }) => Promise<T>,
    ): Promise<T>
    refresh(): Promise<void>
    refreshProjections(id: string): Promise<void>
  }
  connection: {
    state: { getSnapshot(): unknown; subscribe(fn: () => void): () => void }
    reconnect(): void
  }
  inputTriggers: {
    registerSource(source: InputTriggerSource): () => void
  }
  effect(install: () => void | (() => void), label?: string): void
}
