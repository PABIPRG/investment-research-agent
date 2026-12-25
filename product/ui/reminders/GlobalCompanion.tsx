import { useReminderLayer } from './useReminderLayer.js'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Mascot } from '../shell/Mascot.js'
import { useCompanionPresentation } from '../shell/companion-presentation.js'
import { useReminders, respondReminder, reminderPresented, markReminderPresented } from './store.js'
import { ReminderCard } from './ReminderCard.js'
import { useActorPosition } from './useActorPosition.js'
import { useComposerClearance, useCompactReminder } from './useReminderPlacement.js'
import css from './Reminder.module.css'
import { respondAttention, attentionTarget } from './attention.js'
export function GlobalCompanion({
  panel,
  select,
  mobileHeader,
}: {
  panel: string | null
  select: (id: string | null) => void
  mobileHeader?: (reminders: ReactNode) => ReactNode
}) {
  const chat = useCompanionPresentation(),
    reminders = useReminders()
  const item = reminders.owned ? reminders.pending[0] : undefined
  const actor = useRef<HTMLDivElement>(null),
    layer = useRef<HTMLDivElement>(null)
  const [phase, setPhase] = useState<'notice' | 'moving' | 'knocking' | 'waiting'>('notice')
  const phaseItem = useRef<string>()
  // A new queue head continues the same visit; do not send the actor home between cards.
  const shownPhase =
    item && phaseItem.current !== item.id ? (phaseItem.current ? 'waiting' : 'notice') : phase
  const [ready, setReady] = useState('loading')
  const [returning, setReturning] = useState(false)
  const previousItem = useRef(false)
  const reduced =
    typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
  useEffect(() => {
    if (!item || ready === 'loading') return
    const continuing = !!phaseItem.current && phaseItem.current !== item.id
    phaseItem.current = item.id
    if (continuing || reminderPresented(item.id)) {
      markReminderPresented(item.id)
      setPhase('waiting')
      return
    }
    setPhase('notice')
    const moving = !panel && chat.visible && !reduced
    const start = setTimeout(() => setPhase(moving ? 'moving' : 'knocking'), moving ? 100 : 0)
    const knock = setTimeout(
      () => {
        markReminderPresented(item.id)
        setPhase('knocking')
      },
      moving ? 550 : 0,
    )
    const wait = setTimeout(() => setPhase('waiting'), moving ? 4650 : 4100)
    return () => {
      clearTimeout(start)
      clearTimeout(knock)
      clearTimeout(wait)
    }
  }, [item?.id, ready])
  const chatVisible = panel === null && chat.visible
  // Keep the transition and top layer for the whole trip back, including the first render.
  const returningNow = !item && chatVisible && !reduced && (returning || previousItem.current)
  useLayoutEffect(() => {
    if (!item && previousItem.current && chatVisible && !reduced) setReturning(true)
    previousItem.current = !!item
    if (!item) phaseItem.current = undefined
  }, [item, chatVisible, reduced])
  useEffect(() => {
    if (!returning) return
    const end = setTimeout(() => setReturning(false), 450)
    return () => clearTimeout(end)
  }, [returning])
  const blocked = useReminderLayer(layer, !!item || returningNow)
  const [expanded, setExpanded] = useState<'auto' | 'open' | 'closed'>('auto')
  const dismissed = useRef(new Set<string>())
  useEffect(() => {
    // Only a reminder that arrived after the user folded the stack opens the card again.
    if (expanded === 'closed' && item && !dismissed.current.has(item.id)) setExpanded('auto')
  }, [item?.id])
  useLayoutEffect(
    () => setExpanded((value) => (value === 'open' ? 'auto' : value)),
    [panel, item?.id],
  )
  const compact = useCompactReminder()
  const collapsed =
    expanded === 'closed' ||
    (expanded === 'auto' &&
      (panel === 'huohuo-activity' || (panel === null ? compact : !!mobileHeader)))
  // A folded stack is only a badge; the companion goes back to its usual place.
  const card = !!item && !collapsed && !(mobileHeader && blocked)
  useComposerClearance(layer, !!item && panel === null)
  useActorPosition(actor, {
    reminder: card,
    corner: card && (shownPhase !== 'notice' || !chatVisible),
    chat: chatVisible,
    state: `${chat.motion}:${chat.arrival}:${collapsed}`,
    ready,
  })
  const respond = () => {
    if (item) respondReminder(item.id)
  }
  const fold = () => {
    if (!item) return
    dismissed.current = new Set(reminders.pending.map((r) => r.id))
    setExpanded('closed')
    respond()
  }
  const visit = () => {
    if (!item) return
    if (item.kind === 'attention' && item.attention_id) {
      const target = attentionTarget({ ...item, id: item.attention_id, status: 'pending' })
      location.hash = new URL(target, location.href).hash
      fold()
      return
    }
    if (item.kind === 'mandate' && item.mandate_id) {
      const target = new URLSearchParams({ 'huohuo-view': 'mandates', mandate: item.mandate_id })
      if (item.decision_id) target.set('decision', item.decision_id)
      location.hash = target.toString()
    } else if (item.kind === 'strategy' || item.kind === 'evolution') select('huohuo-evolution')
    else select('huohuo-notifications')
    fold()
  }
  const badge = item && collapsed && !(mobileHeader && blocked) && (
    <button
      type="button"
      className={mobileHeader ? css.headerBadge : css.badge}
      data-huohuo-reminder="collapsed"
      onClick={() => setExpanded('open')}
      aria-label={`展开火火提醒，共 ${reminders.pending.length} 条`}
    >
      {mobileHeader && reminders.pending.length > 99 ? '99+' : reminders.pending.length} 条提醒
    </button>
  )
  return (
    <>
      {mobileHeader?.(badge)}
      <div className={css.stage}>
        <div
          ref={actor}
          className={css.actor}
          data-huohuo-global-companion
          data-moving={returningNow || (card && shownPhase === 'moving')}
          style={{ visibility: card || chatVisible ? undefined : 'hidden' }}
        >
          <Mascot
            motion={
              card ? (shownPhase === 'knocking' ? 'gentle_knock' : 'awaiting_reply') : chat.motion
            }
            arrival={!item && chat.arrival}
            visible={card || chatVisible}
            onState={setReady}
          />
        </div>
      </div>
      <div
        ref={layer}
        className={css.layer}
        data-reminder-phase={item ? shownPhase : returningNow ? 'returning' : undefined}
      >
        {!mobileHeader && badge}
        {item && card && (
          <ReminderCard
            item={item}
            count={reminders.pending.length}
            blocked={blocked}
            respond={fold}
            visit={visit}
            snooze={
              item.attention_id
                ? async () => {
                    await respondAttention(item.attention_id!, 'snooze')
                    fold()
                  }
                : undefined
            }
          />
        )}
      </div>
    </>
  )
}
