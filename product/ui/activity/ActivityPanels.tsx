import { useLayoutEffect, useRef, type ReactNode } from 'react'
import css from './Panels.module.css'
/** Retain both views' state; only the active view can be read, focused or operated. */
export function ActivityPanels({
  view,
  recent,
  history,
}: {
  view: 'recent' | 'history'
  recent: ReactNode
  history: ReactNode
}) {
  const panels = useRef<(HTMLDivElement | null)[]>([])
  const previous = useRef(view)
  const latest = useRef(view)
  latest.current = view
  useLayoutEffect(() => {
    const current = view === 'recent' ? 0 : 1
    const old = previous.current === 'recent' ? 0 : 1
    previous.current = view
    panels.current.forEach((panel, index) => {
      if (panel) {
        panel.hidden = index !== current
        panel.inert = index !== current
      }
    })
    const incoming = panels.current[current],
      outgoing = panels.current[old]
    if (
      current === old ||
      !incoming ||
      !outgoing ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return
    const direction = current > old ? 1 : -1
    outgoing.hidden = false
    const options = { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
    const entering = incoming.animate(
      [
        { transform: `translateX(${-direction * 32}px)`, opacity: 0 },
        { transform: 'translateX(0)', opacity: 1 },
      ],
      options,
    )
    const leaving = outgoing.animate(
      [
        { transform: 'translateX(0)', opacity: 1 },
        { transform: `translateX(${direction * 32}px)`, opacity: 0 },
      ],
      options,
    )
    leaving.onfinish = () => {
      if (latest.current === view) outgoing.hidden = true
    }
    return () => {
      entering.cancel()
      leaving.cancel()
      if (latest.current === view) outgoing.hidden = true
    }
  }, [view])
  return (
    <div className={css.viewport}>
      {[recent, history].map((content, index) => {
        const selected = index === (view === 'recent' ? 0 : 1)
        return (
          <div
            key={index}
            ref={(panel) => {
              panels.current[index] = panel
            }}
            className={css.panel}
            data-activity-panel={index === 0 ? 'recent' : 'history'}
            data-active={selected || undefined}
            aria-hidden={!selected || undefined}
            hidden={!selected}
          >
            {content}
          </div>
        )
      })}
    </div>
  )
}
