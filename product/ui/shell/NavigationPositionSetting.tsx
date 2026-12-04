import { Menu, IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { useText } from '../i18n/useText.js'
import { useId, useState } from 'react'
import { useNavigationPosition } from './useNavigationPosition.js'
import css from './NavigationPositionSetting.module.css'

export function NavigationPositionSetting() {
  const t = useText()
  const { position, saved, set } = useNavigationPosition()
  const [open, setOpen] = useState(false)
  const id = useId()
  const items = [
    { id: 'top', label: t('settings.top') },
    { id: 'left', label: t('settings.left') },
  ]
  return (
    <section className={css.row} aria-labelledby={id}>
      <div className={css.label}>
        <span id={id}>{t('settings.position')}</span>
        <small>{t('settings.positionHint')}</small>
      </div>
      <Menu
        open={open}
        onClose={() => setOpen(false)}
        items={items}
        selectedId={position}
        onSelect={(value) => {
          setOpen(false)
          if (value === 'top' || value === 'left') set(value)
        }}
        align="end"
        portal
        anchor={
          <button
            type="button"
            className={css.selector}
            aria-labelledby={`${id} ${id}-value`}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <span id={`${id}-value`}>{items.find((item) => item.id === position)?.label}</span>
            <IconChevronDownOutlineRegular className={css.chevron} />
          </button>
        }
      />
      {!saved && (
        <p className={css.error} role="alert">
          {t('settings.unsaved')}
          <button onClick={() => set(position)}>{t('settings.retry')}</button>
        </p>
      )}
    </section>
  )
}
