import { maxSelectionReferences, parseSelectionMentions } from '../../selection-reference.js'
import type { DshUiContext } from '../dsh-face.js'
import {
  buildSelectionMention,
  consumePendingSelectionAsk,
  listenSelectionLexicon,
  notifySelectionDraftReady,
  previewSelection,
  primeSelectionReferences,
  selectionAskChannelName,
  selectionAskEventName,
  selectionLexicon,
  selectionSourceName,
} from '../references/selection-context.js'
import { suppressConversationIntro } from '../shell/welcome-transition.js'

export function installSelectionSource(ctx: DshUiContext, agentPreset = 'huohuo') {
  ctx.effect(
    () =>
      ctx.inputTriggers.registerSource({
        trigger: '@',
        name: selectionSourceName,
        order: 100,
        candidates: async () => [],
        matchEnter: async (_session, line) => {
          const count = new Set(parseSelectionMentions(line).map((row) => row.mention)).size
          if (count > maxSelectionReferences) {
            throw Error(
              `一条消息最多包含 ${maxSelectionReferences} 条页面摘录，请移除部分摘录后重试。`,
            )
          }
          return undefined
        },
        onPick: () => undefined,
        lexicon: selectionLexicon,
        subscribeLexicon: (_session, listener) => listenSelectionLexicon(listener),
        openReference: (_session, { ref }) => {
          const row = parseSelectionMentions(ref)[0]
          if (!row) return false
          previewSelection(row.target)
          return true
        },
        codec: {
          clipboardText: (ref) => ref,
          serialize: async (ref) => {
            if (!parseSelectionMentions(ref).length) {
              throw Error('摘录引用无效，请重新划选。')
            }
            return ref
          },
        },
      }),
    '火火划词摘录引用',
  )

  ctx.effect(() => {
    const startWithMention = async (mention: string) => {
      if (parseSelectionMentions(mention).length !== 1) return
      primeSelectionReferences(mention)
      suppressConversationIntro()
      const workspace = ctx.workspaces.list.getSnapshot().items.length
        ? undefined
        : await ctx.workspaces.initializeDefault(AbortSignal.timeout(10000)).catch(() => undefined)
      try {
        ctx.uiWorkspace.startSession(workspace?.workspaceId, {
          agentPreset,
          prompt: mention,
          clearPreviousDraft: true,
        })
      } catch {
        notifySelectionDraftReady()
      }
    }

    const onAsk = (event: Event) => {
      const { mention } = (event as CustomEvent).detail || {}
      if (typeof mention !== 'string') return
      void startWithMention(mention)
    }
    window.addEventListener(selectionAskEventName, onAsk)

    let channel: BroadcastChannel | undefined
    if (typeof BroadcastChannel === 'function') {
      channel = new BroadcastChannel(selectionAskChannelName)
      channel.onmessage = (event) => {
        const data = event.data as {
          type?: string
          requestId?: string
          source?: string
          text?: string
          pageTitle?: string
          context?: unknown
        }
        if (data?.type !== 'ask' || typeof data.text !== 'string') return
        if (typeof data.requestId === 'string') {
          channel?.postMessage({ type: 'ack', requestId: data.requestId })
        }
        const mention = buildSelectionMention({
          source: data.source === 'evidence' ? 'evidence' : 'page',
          text: data.text,
          pageTitle: typeof data.pageTitle === 'string' ? data.pageTitle : undefined,
          context:
            data.context && typeof data.context === 'object'
              ? (data.context as import('../../selection-reference.js').SelectionContextMetadata)
              : undefined,
        })
        if (!mention) return
        void startWithMention(mention)
        window.focus()
      }
    }

    const pending = consumePendingSelectionAsk()
    if (pending) {
      const mention = buildSelectionMention(pending)
      if (mention) {
        window.setTimeout(() => void startWithMention(mention), 0)
      }
    }

    return () => {
      window.removeEventListener(selectionAskEventName, onAsk)
      channel?.close()
    }
  }, '划词摘录新开对话')
}
