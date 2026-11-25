import page from './Page.module.css'
import css from './ReadState.module.css'
/** Initial placeholders; a refresh never removes the last successful content. */
export function ReadStatus({
  loading,
  hasData,
  label = '正在加载…',
  compact = false,
}: {
  loading: boolean
  hasData: boolean
  label?: string
  compact?: boolean
}) {
  if (!loading) return null
  if (hasData)
    return (
      <p role="status" className={page.srOnly}>
        正在更新，你可以继续查看当前内容。
      </p>
    )
  return (
    <div className={css.loading} data-compact={compact || undefined}>
      <p role="status">
        <span className={css.dot} aria-hidden="true" />
        {label}
      </p>
      <div className={css.skeleton} aria-hidden="true">
        {[0, 1, 2].map((row) => (
          <div key={row} className={css.row}>
            <span />
            <span />
            <span />
            <span />
          </div>
        ))}
      </div>
    </div>
  )
}
