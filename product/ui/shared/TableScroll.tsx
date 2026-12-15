import { useEffect, useRef, useState, type ReactNode } from 'react'
import css from './TableScroll.module.css'

/**
 * 业务表格的横向滚动容器：宽屏放得下时不添加任何视觉元素；
 * 确实横向溢出时标记左右方向阴影、支持固定首/末列，并在底部提供明确的左右滚动按钮，
 * 让使用普通鼠标滚轮（如 Windows）的用户也能一眼发现并轻松横向查看完整列。
 */
export function TableScroll({
  className = '',
  busy,
  empty,
  stickyFirst = false,
  stickyActions = false,
  children,
}: {
  className?: string
  busy?: boolean
  empty?: ReactNode
  stickyFirst?: boolean
  stickyActions?: boolean
  children: ReactNode
}) {
  const showEmpty = Boolean(empty)
  const scroller = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ left: false, right: false })
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const update = () => {
      const max = el.scrollWidth - el.clientWidth
      const left = el.scrollLeft > 1
      const right = max - el.scrollLeft > 1
      setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
    observer?.observe(el)
    if (el.firstElementChild) observer?.observe(el.firstElementChild)
    return () => {
      el.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [showEmpty])
  // Empty states must fit the viewport, independently of the data columns' minimum width.
  if (showEmpty)
    return (
      <div className={className} aria-busy={busy}>
        {empty}
      </div>
    )
  const step = (dir: -1 | 1) => {
    const el = scroller.current
    if (!el) return
    const distance = Math.max(200, Math.round(el.clientWidth * 0.55))
    const reduced =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollBy({ left: dir * distance, behavior: reduced ? 'auto' : 'smooth' })
  }
  return (
    <div
      className={`${css.root} ${className}`}
      data-sticky-first={stickyFirst || undefined}
      data-sticky-actions={stickyActions || undefined}
      data-more-left={edges.left || undefined}
      data-more-right={edges.right || undefined}
      aria-busy={busy}
    >
      <div ref={scroller} className={css.scroller}>
        {children}
      </div>
      {(edges.left || edges.right) && (
        <div className={css.bar}>
          <span className={css.hint}>左右滚动查看完整列</span>
          <div className={css.nav}>
            <button
              type="button"
              className={css.step}
              disabled={!edges.left}
              aria-label="向左滚动表格"
              onClick={() => step(-1)}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path
                  d="M10 3.5L5.5 8 10 12.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <button
              type="button"
              className={css.step}
              disabled={!edges.right}
              aria-label="向右滚动表格"
              onClick={() => step(1)}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path
                  d="M6 3.5L10.5 8 6 12.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
