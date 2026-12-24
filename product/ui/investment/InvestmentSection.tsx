import type { ReactNode } from 'react'
import { InfoTip } from '../shared/InfoTip.js'
import css from './Sections.module.css'
export function InvestmentSection({
  title,
  titleTip,
  titleExtra,
  hint,
  actions,
  children,
}: {
  title: string
  titleTip?: string
  titleExtra?: ReactNode
  hint?: string
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <section className={css.section} aria-label={title}>
      <header className={css.heading}>
        <div className={css.headingMain}>
          <div className={css.titleRow}>
            <h3>{title}</h3>
            {titleTip && <InfoTip text={titleTip} label={`${title}说明`} align="start" />}
            {titleExtra}
          </div>
          {hint && <p>{hint}</p>}
        </div>
        {actions && <div className={css.actions}>{actions}</div>}
      </header>
      <div className={css.content}>{children}</div>
    </section>
  )
}
