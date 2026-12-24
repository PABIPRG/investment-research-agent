import { useEffect, useRef, useState } from 'react'
import { MenuHistory } from './menu-history.js'

const collapseKey = 'huohuo.sidebar-collapsed'
const narrowQuery = '(max-width: 1100px)'

/** 窄视口（≤1100px，含手机）回退为顶部栏 + 抽屉。 */
export function useNarrowViewport() {
  const [narrow, setNarrow] = useState(() => window.matchMedia(narrowQuery).matches)
  useEffect(() => {
    const mq = window.matchMedia(narrowQuery)
    const update = () => setNarrow(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])
  return narrow
}

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(collapseKey) === '1'
  } catch {
    return false
  }
}

/** 记住侧边栏收起状态；窄视口下不适用（走顶部栏，状态原样保留）。 */
export function useSidebarCollapse() {
  const [collapsed, setCollapsed] = useState(readCollapsed)
  useEffect(() => {
    try {
      localStorage.setItem(collapseKey, collapsed ? '1' : '0')
    } catch {}
  }, [collapsed])
  return [collapsed, setCollapsed] as const
}

export function useNavigationMenu(compact: boolean) {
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
    compact,
    open,
    show: () => owner.current!.open(),
    close: () => owner.current!.close(),
  }
}
