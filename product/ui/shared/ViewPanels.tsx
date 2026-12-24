import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import css from './ViewPanels.module.css'

/** Directional 220ms entry motion for tab bodies that unmount inactive views. */
export function useDirectionalMotion<T extends string>(
  container: RefObject<HTMLElement>,
  active: T,
  order: readonly T[],
) {
  const previous = useRef(active)
  useLayoutEffect(() => {
    const current = order.indexOf(active)
    const old = order.indexOf(previous.current)
    previous.current = active
    const node = container.current
    if (
      current === old ||
      current < 0 ||
      old < 0 ||
      !node ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return
    const direction = current > old ? 1 : -1
    const anim = node.animate(
      [
        { transform: `translateX(${-direction * 24}px)`, opacity: 0 },
        { transform: 'translateX(0)', opacity: 1 },
      ],
      { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    )
    return () => anim.cancel()
  }, [container, active, order.join('|')])
}

/** Retain sibling views' state and animate 220ms directional transitions; inactive views stay inert. */
export function ViewPanels<T extends string>({
  active,
  items,
  panelAttr = 'data-view-panel',
}: {
  active: T
  items: readonly { key: T; content: ReactNode }[]
  panelAttr?: string
}) {
  const panels = useRef<(HTMLDivElement | null)[]>([])
  const order = items.map((item) => item.key)
  const previous = useRef(active)
  const latest = useRef(active)
  latest.current = active
  useLayoutEffect(() => {
    const current = order.indexOf(active)
    const old = order.indexOf(previous.current)
    previous.current = active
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
      current < 0 ||
      old < 0 ||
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
      if (latest.current === active) outgoing.hidden = true
    }
    return () => {
      entering.cancel()
      leaving.cancel()
      if (latest.current === active) outgoing.hidden = true
    }
  }, [active, order.join('|')])
  return (
    <div className={css.viewport}>
      {items.map((item, index) => {
        const selected = item.key === active
        return (
          <div
            key={item.key}
            ref={(panel) => {
              panels.current[index] = panel
            }}
            className={css.panel}
            {...{ [panelAttr]: item.key }}
            data-active={selected || undefined}
            aria-hidden={!selected || undefined}
            hidden={!selected}
          >
            {item.content}
          </div>
        )
      })}
    </div>
  )
}
