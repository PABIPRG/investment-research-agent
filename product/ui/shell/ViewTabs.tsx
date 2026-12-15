import { useText } from '../i18n/useText.js'
import { ViewSwitch } from '../shared/ViewSwitch.js'
import css from './Conversation.module.css'
export function ViewTabs({
  view,
  select,
}: {
  view: 'chat' | 'trajectory'
  select: (view: 'chat' | 'trajectory') => void
}) {
  const t = useText()
  return (
    <ViewSwitch
      label={t('chat.views')}
      value={view}
      onChange={select}
      className={css.viewTabs}
      options={{ chat: t('nav.chat'), trajectory: t('chat.trajectory') }}
    />
  )
}
