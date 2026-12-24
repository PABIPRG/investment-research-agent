import { useState } from 'react'
import { statuses, type MandateView } from '../mandates/model.js'
import css from './ResearchLinks.module.css'

/**
 * 持仓行的研究关联：纵向列出跟踪该证券的委托目标，单行省略、悬停看全文，
 * 替代横向铺开的“查看委托 / 查看委托 2”，避免撑宽表格且让用户知道点进去是哪项委托。
 */
export function ResearchLinks({
  mandates,
  visit,
}: {
  mandates: MandateView[]
  visit?: (mandate: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const shown = expanded ? mandates : mandates.slice(0, 2)
  return (
    <ul className={css.links}>
      {shown.map((m) => {
        const goal = m.revision.goal?.trim() || '未填写目标的委托'
        const status = m.mandate.status
        return (
          <li key={m.mandate.mandate_id}>
            <button
              type="button"
              className={css.link}
              title={`${goal}${status !== 'tracking' ? `（${statuses[status] || status}）` : ''}`}
              onClick={() => visit?.(m.mandate.mandate_id)}
            >
              {goal}
            </button>
            {status !== 'tracking' && <small>{statuses[status] || '状态待核对'}</small>}
          </li>
        )
      })}
      {mandates.length > shown.length && (
        <li>
          <button type="button" className={css.extra} onClick={() => setExpanded(true)}>
            另 {mandates.length - shown.length} 项委托
          </button>
        </li>
      )}
    </ul>
  )
}
