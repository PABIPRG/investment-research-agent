import type { CSSProperties, ReactNode } from 'react'
import { entityTypeMarkData } from './mark.js'
import css from './EntityTypeMark.module.css'

/** Shared with the native question adapter; colors describe type, never status/permission. */
export function EntityTypeMark({ code, children }: { code?: string; children?: ReactNode }) {
  const type = entityTypeMarkData(code)
  return (
    <span
      className={css.mark}
      data-huohuo-entity-family={type.family}
      data-huohuo-entity-type={code}
    >
      <span
        className={css.icon}
        aria-hidden="true"
        style={{ '--hh-entity-icon': type.mask } as CSSProperties}
      />
      <span>
        {type.label}
        {children != null ? <> · {children}</> : null}
      </span>
    </span>
  )
}
