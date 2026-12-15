import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import css from './ShowMore.module.css'

/**
 * 列表末尾统一的“查看更多”入口。
 * 本地分批展开（已知剩余数量）与向服务端读取更早记录（剩余未知）共用同一外观、
 * 加载态与读屏反馈；只负责展示，分批大小与读取逻辑仍由调用方持有。
 */
export function ShowMore({
  onMore,
  label = '查看更多',
  remaining,
  unit = '条',
  loading = false,
  loadingLabel = '正在加载…',
  disabled = false,
  hint,
}: {
  onMore: () => void
  label?: string
  /** 已在本地、尚未展示的数量；服务端分页无法预知时省略。 */
  remaining?: number
  unit?: string
  loading?: boolean
  loadingLabel?: string
  disabled?: boolean
  /** 按钮下方的一行补充说明，仅在确有必要时提供。 */
  hint?: string
}) {
  return (
    <div className={css.root}>
      <Button
        variant="outline"
        className={css.trigger}
        onClick={onMore}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
      >
        <span>{loading ? loadingLabel : label}</span>
        {!loading && remaining !== undefined && remaining > 0 && (
          <span className={css.count}>
            还有 {remaining} {unit}
          </span>
        )}
        {loading ? (
          <span className={css.spinner} aria-hidden="true" />
        ) : (
          <svg className={css.icon} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path
              d="M4 6l4 4 4-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </Button>
      {hint && <small className={css.hint}>{hint}</small>}
    </div>
  )
}
