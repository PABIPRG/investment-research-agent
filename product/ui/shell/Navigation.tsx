import { useText } from '../i18n/useText.js'
import { useActivity } from '../activity/store.js'
import { NAV_ICONS } from './NavIcons.js'
import rootCss from './Root.module.css'
import sidebarCss from './Sidebar.module.css'
import type { Actions } from './types.js'

const NAV = [
  [null, 'nav.chat'],
  ['huohuo-research', 'nav.mandates'],
  ['huohuo-activity', 'nav.activity'],
  ['huohuo-investment', 'nav.investment'],
  ['huohuo-evolution', 'nav.evolution'],
  ['huohuo-notifications', 'nav.notifications'],
] as const

export function Navigation({
  panel,
  select,
  variant = 'rail',
  collapsed = false,
  sessionSelected = false,
  className,
}: {
  panel: string | null
  select: Actions['select']
  variant?: 'rail' | 'drawer' | 'top'
  collapsed?: boolean
  sessionSelected?: boolean
  className?: string
}) {
  const t = useText()
  const activity = useActivity()
  const rail = variant === 'rail'
  return (
    <nav className={className} aria-label={variant === 'drawer' ? t('nav.pages') : t('nav.main')}>
      {NAV.map(([id, key]) => {
        const title = t(key)
        const Icon = NAV_ICONS[id ?? '']
        const count = activity.count
        const activityHint =
          id === 'huohuo-activity' && count > 0 ? t('nav.newActivity', { count }) : undefined
        return (
          <button
            key={id ?? 'chat'}
            aria-current={panel === id && !(id === null && sessionSelected) ? 'page' : undefined}
            aria-label={rail && collapsed ? (activityHint ?? title) : activityHint}
            title={title}
            onClick={() => select(id)}
          >
            {rail && (
              <span className={sidebarCss.navIcon} aria-hidden="true">
                <Icon size={16} />
              </span>
            )}
            <span className={rail ? sidebarCss.navLabel : undefined}>{title}</span>
            {id === 'huohuo-activity' && count > 0 && (
              <>
                {rail && (
                  <span className={sidebarCss.dot} aria-hidden="true" title={activityHint} />
                )}
                <span
                  className={rail ? sidebarCss.badge : rootCss.badge}
                  title={`${t('nav.activityCount', { count })}${activity.error ? t('nav.refreshFailed') : ''}`}
                  aria-hidden="true"
                >
                  {count > 99 ? '99+' : count}
                </span>
              </>
            )}
          </button>
        )
      })}
    </nav>
  )
}
