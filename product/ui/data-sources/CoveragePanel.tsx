import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import table from './Coverage.module.css'
import { revealSourceRow } from './source-motion.js'

export type PanelSelection = {
  market: string
  capability: string
  button: HTMLButtonElement
  top: number
  from: number
}

const timing = { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }

export function CoveragePanel({
  id,
  active,
  children,
}: {
  id: string
  active?: PanelSelection
  children: (market: string) => ReactNode
}) {
  const clip = useRef<HTMLDivElement>(null)
  const interrupted = useRef<number>()
  const [last, keep] = useState<string>()
  const market = active?.market ?? last
  useLayoutEffect(() => {
    const box = clip.current
    const detail = box?.firstElementChild
    if (!box || !detail) return
    box.inert = !active
    if (active) keep(active.market)
    const from = active?.from ?? interrupted.current ?? box.getBoundingClientRect().height
    interrupted.current = undefined
    const to = active ? detail.getBoundingClientRect().height : 0
    const depth = Math.min(to + 6, 145)
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !box.animate) {
      if (!active) keep(undefined)
      else revealSourceRow(active.button, active.top, depth)
      return
    }
    const size = box.animate([{ height: from + 'px' }, { height: to + 'px' }], {
      ...timing,
      fill: active ? 'none' : 'forwards',
    })
    const enter =
      active &&
      detail.animate(
        [
          { opacity: 0.24, transform: 'translateY(-3px)' },
          { opacity: 1, transform: 'translateY(0)' },
        ],
        timing,
      )
    const stop = active && revealSourceRow(active.button, active.top, depth, size)
    if (!active) size.onfinish = () => keep(undefined)
    return () => {
      stop?.()
      if (size.playState === 'running') interrupted.current = box.getBoundingClientRect().height
      size.onfinish = null
      size.cancel()
      enter?.cancel()
    }
  }, [active])

  if (!market) return null
  return (
    <tr aria-hidden={active ? undefined : true}>
      <td className={table.panel} colSpan={4}>
        <div className={table.clip} id={id} ref={clip}>
          {children(market)}
        </div>
      </td>
    </tr>
  )
}
