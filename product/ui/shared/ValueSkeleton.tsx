import css from './ReadState.module.css'

/** Compact inline skeleton distinguishing loading values from empty "—". */
export function ValueSkeleton({
  width = '68px',
  label = '加载中',
}: {
  width?: string
  label?: string
}) {
  return <span className={css.valueSkeleton} style={{ width }} role="status" aria-label={label} />
}
