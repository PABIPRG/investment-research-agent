import { useText } from '../i18n/useText.js'
import { useRef } from 'react'
import { SlidingPill } from '../shared/SlidingPill.js'
import css from './Conversation.module.css'
export function ViewTabs({
  view,
  select,
}: {
  view: 'chat' | 'trajectory'
  select: (view: 'chat' | 'trajectory') => void
}) {
  const t = useText()
  const container = useRef<HTMLDivElement>(null)
  return (
    <div ref={container} className={css.viewTabs} aria-label={t('chat.views')}>
      <SlidingPill container={container} selected={view} />
      <button aria-pressed={view === 'chat'} onClick={() => select('chat')}>
        {t('nav.chat')}
      </button>
      <button aria-pressed={view === 'trajectory'} onClick={() => select('trajectory')}>
        {t('chat.trajectory')}
      </button>
    </div>
  )
}
