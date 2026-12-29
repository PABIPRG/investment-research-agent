import { assign, setup } from 'xstate'
import type { CompanionMotion } from '../../product/ui/companion-state'
import { motionDuration, studyKeys } from '../../product/ui/assets/companion/motion-sampling.js'
import { levelLabel } from '../../product/ui/reminders/emphasis'

// This tour is a synthetic conversation, not an inference about actual tool order.
export const sequence = [
  'idle',
  'listening',
  'thinking',
  'working',
  'finance',
  'filings',
  'comparison',
  'speaking',
  'awaiting_reply',
] as const
export const notices = ['clue', 'opportunity', 'risk', 'focus'] as const
export type Notice = (typeof notices)[number]
export type Research = (typeof sequence)[number] | 'sigh'
export type Scene = Research | Notice
export const isNotice = (id: Scene): id is Notice => notices.some((n) => n === id)

export const labels: Record<Scene, string> = {
  idle: '待命',
  listening: '倾听',
  thinking: '思考',
  working: '整理',
  finance: '核财报',
  filings: '查公告',
  comparison: '比同行',
  speaking: '回答',
  awaiting_reply: '等回复',
  sigh: '轻叹',
  ...levelLabel,
  focus: '极端聚焦',
}

export const gesture: Record<Notice, CompanionMotion> = {
  clue: 'gentle_knock',
  opportunity: 'discovery',
  risk: 'cautious',
  focus: 'cautious',
}

const duration: Partial<Record<Research, number>> = {
  idle: 1800,
  listening: 2600,
  speaking: 3300,
  awaiting_reply: 2700,
}
type Context = { running: boolean; paused: boolean; take: number; variant: string }
type Event =
  | { type: 'select'; scene: Scene; travel?: boolean; keepVariant?: boolean }
  | { type: 'compare'; travel?: boolean }
  | { type: 'tour' | 'stop' | 'pause' | 'resume' | 'close' }

const machine = setup({
  types: {} as { context: Context; events: Event },
  delays: {
    fullGesture: ({ context }) => motionDuration(context.variant),
  },
  guards: {
    running: ({ context }) => context.running,
    travel: ({ event }) => 'travel' in event && !!event.travel,
  },
  actions: {
    start: assign({ running: true, paused: false }),
    manual: assign({ running: false, paused: false }),
    enter: assign({ take: ({ context }) => context.take + 1 }),
    study: assign(({ context, event }, { scene }: { scene: Research }) => {
      // Let reviewers see every take in order. The product chooses randomly.
      const keys: string[] = studyKeys(scene)
      const last = keys.indexOf(context.variant)
      const keep = event.type === 'close' || (event.type === 'select' && event.keepVariant)
      const next = keep && last >= 0 ? last : last + 1
      return { take: context.take + 1, variant: keys[next] ?? keys[0] ?? '' }
    }),
  },
})

function preview(scene: Scene) {
  return {
    guard: ({ event }: { event: Event }) => event.type === 'select' && event.scene === scene,
    target: (isNotice(scene) ? '.notice.' : '.research.') + scene,
    actions: 'manual' as const,
    reenter: true,
  }
}

function study(scene: (typeof sequence)[number], i: number) {
  const next = sequence[i + 1]
  return [
    scene,
    {
      entry: { type: 'study', params: { scene } },
      after: {
        [duration[scene] ?? 'fullGesture']: next
          ? { guard: 'running', target: next }
          : { guard: 'running', target: 'idle', actions: 'manual' },
      },
    },
  ]
}

function alertState(scene: Notice, i: number) {
  const next = notices[i + 1]
  // The card stays open. Its one-shot gesture ends even in manual mode.
  return [
    scene,
    {
      entry: 'enter',
      initial: 'route',
      states: {
        route: { always: [{ guard: 'travel', target: 'moving' }, { target: 'gesture' }] },
        moving: { after: { 550: 'gesture' } },
        gesture: { after: { [motionDuration(gesture[scene])]: 'waiting' } },
        waiting: {
          after: {
            1250: next
              ? { guard: 'running', target: '#notices.' + next }
              : { guard: 'running', actions: 'manual' },
          },
        },
      },
    },
  ]
}

export const chart = machine.createMachine({
  id: 'huohuo',
  initial: 'research',
  context: { running: false, paused: false, take: 0, variant: '' },
  on: {
    select: [...sequence, 'sigh' as const, ...notices].map(preview),
    tour: { target: '.research.idle', actions: 'start', reenter: true },
    compare: { target: '.notice.clue', actions: 'start', reenter: true },
    stop: { actions: 'manual' },
    pause: { actions: assign({ paused: true }) },
    resume: { actions: assign({ paused: false }) },
  },
  states: {
    research: {
      initial: 'thinking',
      states: {
        ...Object.fromEntries(sequence.map(study)),
        sigh: { entry: 'enter', after: { 1600: 'idle' } },
        previous: { id: 'previous', type: 'history', history: 'deep' },
      },
    },
    notice: {
      id: 'notices',
      initial: 'clue',
      on: { close: { target: '#previous', actions: 'manual' } },
      states: Object.fromEntries(notices.map(alertState)),
    },
  },
})

export function current(value: unknown) {
  const state = value as
    | { research: Research }
    | { notice: Record<Notice, 'moving' | 'gesture' | 'waiting'> }
  if ('research' in state)
    return { scene: state.research, motion: state.research, waiting: false, moving: false }
  const scene = Object.keys(state.notice)[0] as Notice
  const waiting = state.notice[scene] === 'waiting'
  const moving = state.notice[scene] === 'moving'
  return {
    scene,
    motion: waiting || moving ? ('awaiting_reply' as const) : gesture[scene],
    waiting,
    moving,
  }
}
