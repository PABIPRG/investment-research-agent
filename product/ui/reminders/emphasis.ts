import type { Feed, Reminder, ReminderState } from './model.js'

export const levelLabel = { risk: '紧急风险', opportunity: '重点机会', clue: '普通线索' }
export const reasonLabel = {
  stop_loss: '止损线',
  take_profit: '止盈线',
  low_buy: '低吸观察价',
  t_watch: '做 T 观察线',
  price_condition: '提醒价',
}

/** Accept only a complete, live projection on its own decision. No inference from text. */
export function emphasisFor(row: Reminder | undefined, now: number) {
  const cue = row?.emphasis
  if (
    !cue ||
    row?.kind !== 'mandate' ||
    row.persistent !== true ||
    typeof row.decision_id !== 'string' ||
    typeof row.mandate_id !== 'string' ||
    !row.decision_id ||
    !row.mandate_id ||
    row.id !== 'decision:' + row.decision_id ||
    typeof cue.focus !== 'boolean' ||
    ![cue.source_at, cue.expires_at, cue.line, cue.value].every(
      (n) => Number.isFinite(n) && n > 0,
    ) ||
    !Number.isFinite(now) ||
    cue.source_at > now ||
    now >= cue.expires_at
  )
    return
  if (
    cue.level === 'risk' &&
    cue.reason === 'stop_loss' &&
    (cue.focus ? cue.value < cue.line : cue.value <= cue.line)
  )
    return cue
  if (cue.focus) return
  if (
    cue.level === 'opportunity' &&
    ((cue.reason === 'low_buy' && cue.value <= cue.line) ||
      (cue.reason === 't_watch' && cue.value >= cue.line))
  )
    return cue
  if (
    cue.level === 'clue' &&
    (cue.reason === 'price_condition' || (cue.reason === 'take_profit' && cue.value >= cue.line))
  )
    return cue
}

/** Stable at equal priority. The existing queue remains the sole owner of pending IDs. */
export function reminderHead(rows: readonly Reminder[], now: number) {
  let head: Reminder | undefined
  let score = -1
  for (const row of rows) {
    const cue = emphasisFor(row, now)
    const priority = cue?.focus
      ? 3
      : cue?.level === 'risk'
        ? 2
        : cue?.level === 'opportunity'
          ? 1
          : 0
    if (priority > score) {
      head = row
      score = priority
    }
  }
  return head
}

export function newFocus(previous: ReminderState, feed: Feed, resuming: boolean, now: number) {
  if (resuming || previous.scope !== feed.scope) return
  const row = reminderHead(feed.items, now)
  if (
    row &&
    emphasisFor(row, now)?.focus &&
    !previous.seen.includes(row.id) &&
    !previous.pending.some((old) => old.id === row.id)
  )
    return row.id
}
