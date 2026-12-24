import { parseMentions } from '../../mandate-reference.js'
import {
  loadReference,
  primeDraftReferences,
  sourceName,
  referenceLexicon,
  listenReferenceLexicon,
} from '../references/context.js'
import { loadMandateCandidates } from '../references/candidates.js'
import { openPicker } from '../references/picker-events.js'
import type { DshUiContext } from '../dsh-face.js'
export function installMandateSource(ctx: DshUiContext, agentPreset = 'huohuo') {
  ctx.effect(
    () =>
      ctx.inputTriggers.registerSource({
        trigger: '@',
        name: sourceName,
        order: -100,
        candidates: async (_session, req) => {
          const rows = await loadMandateCandidates(req.query, req.signal)
          for (const row of rows) {
            if (row.kind === 'reference') primeDraftReferences(row.reference)
          }
          return rows.map((row) =>
            row.kind === 'reference'
              ? {
                  name: row.label,
                  label: row.label,
                  description: row.description,
                  value: row.reference,
                  section: row.section,
                  icon: 'file' as const,
                }
              : {
                  name: row.label,
                  section: row.message,
                  value:
                    row.action === 'retry'
                      ? 'action:retry:' + encodeURIComponent(req.query)
                      : 'action:' + row.action,
                },
          )
        },
        matchEnter: async (_session, line) => {
          if (new Set(parseMentions(line).map((row) => JSON.stringify(row.target))).size > 3)
            throw Error('一条消息最多引用三项委托，请移除部分引用后重试。')
          return undefined
        },
        onPick: ({ candidate, session, span }) => {
          if (candidate.value === 'action:mandates') {
            ctx.layout.selectPanel('huohuo-research')
            return 'handled'
          }
          if (candidate.value === 'action:clear') return { text: '@', continue: true }
          if (candidate.value?.startsWith('action:retry:')) {
            openPicker(session.sessionId, {
              selection: span,
              query: decodeURIComponent(candidate.value.slice('action:retry:'.length)),
            })
            return 'handled'
          }
          const value = candidate.value || '@' + candidate.name,
            row = value ? parseMentions(value)[0] : undefined
          if (!row) return undefined
          primeDraftReferences(value!)
          return {
            insert: {
              source: sourceName,
              ref: value!,
              label: row.label,
              clipboardText: value!,
              appearance: 'file',
            },
          }
        },
        lexicon: referenceLexicon,
        subscribeLexicon: (_session, listener) => listenReferenceLexicon(listener),
        openReference: (_session, { ref }) => {
          const row = parseMentions(ref)[0]
          if (!row) return false
          sessionStorage.setItem(
            'huohuo-return',
            JSON.stringify({ mandate: row.target.mandate, execution: row.target.execution }),
          )
          ctx.layout.selectPanel('huohuo-research')
          return true
        },
        codec: {
          clipboardText: (ref) => ref,
          serialize: async (ref, signal) => {
            const row = parseMentions(ref)[0]
            if (!row) throw Error('委托引用无效，请重新选择。')
            await loadReference(row.target, signal)
            return ref
          },
        },
      }),
    '火火委托引用',
  )
  ctx.effect(() => {
    const ask = (event: Event) => {
      const { mention, question } = (event as CustomEvent).detail || {}
      if (
        typeof mention !== 'string' ||
        parseMentions(mention).length !== 1 ||
        typeof question !== 'string'
      )
        return
      ctx.layout.selectPanel(null)
      ctx.uiWorkspace.startSession(undefined, {
        agentPreset,
        prompt: mention + '\n' + question,
        clearPreviousDraft: false,
      })
    }
    window.addEventListener('huohuo-ask-mandate', ask)
    return () => window.removeEventListener('huohuo-ask-mandate', ask)
  }, '委托提问草稿')
}
