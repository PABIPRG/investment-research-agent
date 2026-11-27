import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { MenuHistory } from './menu-history.js'

export type HeaderFit = 'full' | 'tight' | 'compact'
const presenceIcon = 36,
  settingsWidth = 44

/**
 * Keep the page tabs visible as long as they fit: first drop the wordmark and shorten the
 * companion toggle, and only fall back to the drawer when the tabs themselves cannot fit.
 */
export function useHeaderFit(
  header: RefObject<HTMLElement>,
  brand: RefObject<HTMLElement>,
  measure: RefObject<HTMLElement>,
) {
  const [fit, setFit] = useState<HeaderFit>('full')
  const fullBrand = useRef(0)
  useLayoutEffect(() => {
    const top = header.current,
      logo = brand.current,
      row = measure.current
    if (!top || !logo || !row) return
    const update = () => {
      const style = getComputedStyle(top)
      const gap = parseFloat(style.columnGap) || 0
      const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
      fullBrand.current = Math.max(fullBrand.current, logo.offsetWidth)
      const mark = (logo.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0
      const nav = (row.querySelector('nav') as HTMLElement | null)?.offsetWidth ?? 0
      const presence = row.querySelector<HTMLElement>('[data-measure-presence]')?.offsetWidth ?? 0
      const gaps = gap * (presence ? 3 : 2)
      const rest = padding + nav + settingsWidth + gaps
      const width = top.clientWidth
      setFit(
        width >= Math.ceil(rest + fullBrand.current + presence)
          ? 'full'
          : width >= Math.ceil(rest + mark + (presence ? presenceIcon : 0))
            ? 'tight'
            : 'compact',
      )
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(top)
    observer.observe(row)
    return () => observer.disconnect()
  }, [header, brand, measure])
  return fit
}

export function useNavigationMenu(fit: HeaderFit) {
  const compact = fit === 'compact'
  const [open, setOpen] = useState(false)
  const owner = useRef<MenuHistory>()
  const eligible = useRef(compact)
  if (!owner.current) owner.current = new MenuHistory(window.history, crypto.randomUUID(), setOpen)
  useEffect(() => {
    eligible.current = compact
    if (!compact) owner.current!.close()
  }, [compact])
  useEffect(() => {
    const pop = () => owner.current!.pop(eligible.current)
    window.addEventListener('popstate', pop)
    return () => {
      window.removeEventListener('popstate', pop)
      owner.current!.close()
    }
  }, [])
  return {
    fit,
    compact,
    open,
    show: () => owner.current!.open(),
    close: () => owner.current!.close(),
  }
}
