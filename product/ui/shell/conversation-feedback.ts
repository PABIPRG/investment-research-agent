import type {
  PendingSubmission,
  SessionSnapshot,
} from '@deepseek-ai/dsh-api-session-controller/client'

type Session = Pick<SessionSnapshot, 'blank'> &
  Partial<Pick<SessionSnapshot, 'running' | 'awaitingFirstTurn'>> & {
    pendingSubmissions?: readonly Pick<PendingSubmission, 'placement'>[]
    promptError?: { op: 'send' | 'stop' } | null
  }

/** Local echoes precede durable admission. A queued follow-up does not start a new turn. */
export function conversationFeedback(
  session: Session,
  status?: { running?: boolean; pendingInteraction?: unknown },
) {
  const sending = session.pendingSubmissions?.some((item) => item.placement === 'transcript')
  const waiting = session.awaitingFirstTurn && session.promptError?.op !== 'send'
  const running = status?.running ?? session.running
  const pending = !!status?.pendingInteraction
  let phase: 'sending' | 'waiting' | 'running' | undefined
  if (!pending) {
    if (running) phase = 'running'
    else if (waiting && !session.blank) phase = 'waiting'
    else if (sending || waiting) phase = 'sending'
  }
  return { blank: session.blank && !phase && !pending, phase } as const
}
