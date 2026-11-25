import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'

export const evidenceNodeKind = 'huohuo-evidence-index'
const types = new Set([
  'turn/start',
  'turn/end',
  'step/start',
  'step/end',
  'tool/call',
  'tool/result',
  'assistant/message',
  'assistant/live-chunk',
])

/** A display projection of DSH events; evidence remains in the existing owned ledger. */
export const evidenceNode: ConversationNodeDefinition = {
  kind: evidenceNodeKind,
  target: 'chat',
  match(event) {
    if (!types.has(event.type) || !('turn' in event.data)) return null
    return { id: String(event.data.turn), role: 'start' }
  },
  start: () => null,
  update: () => null,
  publication: ({ event }) =>
    event.type === 'assistant/live-chunk' ? 'animation-frame' : 'immediate',
  buildViewNode(context) {
    const last = context.matches.at(-1)
    const durable = context.matches.findLast(({ event }) => event.type !== 'assistant/live-chunk')
    if (!last || !durable || !('turn' in last.location)) return null
    const hasEvidence = context.matches.some(
      ({ event }) =>
        event.type === 'tool/result' &&
        Array.isArray(event.data.meta) &&
        event.data.meta.length > 0,
    )
    if (!hasEvidence) return null
    const turn = last.location.turn
    // Once closed, use DSH's native turnTail contribution so this display-only
    // projection cannot become the last content node and disable message forks.
    // Published nodes must retire with hidden visibility; DSH forbids withdrawing them.
    const closed = turn.status === 'closed'
    const finalMessage = context.matches.findLast(({ event }) => event.type === 'assistant/message')
    return {
      key: context.key,
      id: context.id,
      kind: evidenceNodeKind,
      target: 'chat',
      anchorSeq: closed
        ? (finalMessage?.event.seq ?? durable.event.seq) - 0.01
        : last.event.seq + 0.1,
      visibility: closed ? 'hidden' : 'visible',
      groupTree: 'turn',
      location: { kind: 'turn', turn },
      data: { turn: turn.turn, seq: durable.event.seq, running: !closed },
    }
  },
}
