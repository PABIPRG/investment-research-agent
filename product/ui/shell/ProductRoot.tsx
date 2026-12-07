import { useText } from '../i18n/useText.js'
import { GlobalCompanion } from '../reminders/GlobalCompanion.js'
import { useEffect, useLayoutEffect, useState } from 'react'
import type { ChatRuntime } from '../dsh-face.js'
import { BrandMark } from './Brand.js'
import rootCss from './Root.module.css'
import sidebarCss from './Sidebar.module.css'
import type { Actions } from './types.js'
import { HeaderMark } from './HeaderMark.js'
import { Navigation } from './Navigation.js'
import { MobileNavigation } from './MobileNavigation.js'
import { useNavigationMenu, useNarrowViewport, useSidebarCollapse } from './useNavigationMenu.js'
import { useQuiet } from './useQuiet.js'

import { EnvironmentNotice } from './EnvironmentNotice.js'
import { useNavigationPosition } from './useNavigationPosition.js'
import { navigationMode } from './navigation-preference.js'
import { PanelToggleIcon, PresenceIcon } from './NavIcons.js'
import { parseProductLink } from '../navigation.js'
export function ProductRoot(props: ChatRuntime & Actions) {
  const t = useText()
  const { quiet, toggle } = useQuiet()
  const narrow = useNarrowViewport()
  const [collapsed, setCollapsed] = useSidebarCollapse()
  const { position } = useNavigationPosition()
  const mode = navigationMode(position, narrow, collapsed)
  const menu = useNavigationMenu(narrow)
  const panel = props.usePanelInfo((s) => s.activePanelId),
    list = props.useSessions((s) => s),
    workspaces = props.useWorkspaces((s) => s)
  const [requestedSession, requestSession] = useState(
    () => parseProductLink(window.location.hash)?.session,
  )
  useEffect(() => {
    document.documentElement.dataset.huohuoPanel = panel ?? 'chat'
    if (panel !== null) props.homeEntry.cancel()
    return () => {
      delete document.documentElement.dataset.huohuoPanel
    }
  }, [panel])
  useLayoutEffect(() => {
    document.documentElement.dataset.huohuoSidebar = mode
    return () => {
      delete document.documentElement.dataset.huohuoSidebar
    }
  }, [mode])
  useEffect(() => {
    const navigate = (event: Event) => {
      props.homeEntry.cancel()
      requestSession((event as CustomEvent<string>).detail)
    }
    window.addEventListener('huohuo-session-view', navigate)
    return () => window.removeEventListener('huohuo-session-view', navigate)
  }, [])
  useEffect(() => {
    if (!requestedSession || list.phase !== 'ready' || workspaces.phase !== 'ready') return
    // DSH 的会话控制器在投影就绪后才能 retain 已有会话，冷启动入口也走同一边界。
    props.openHistory(requestedSession)
    requestSession(undefined)
  }, [requestedSession, list.phase, workspaces.phase])
  const renderBrand = () => (
    <a
      className={rootCss.brand}
      href="#"
      aria-label={t('brand.home')}
      onClick={(e) => {
        e.preventDefault()
        props.start()
      }}
    >
      <HeaderMark />
      <span className={rootCss.wordmark}>
        <strong>{t('brand.name')}</strong>
        <small>{t('brand.tagline')}</small>
      </span>
    </a>
  )
  return (
    <div className={rootCss.root} data-huohuo-navigation="1.4-r1">
      <GlobalCompanion panel={panel} select={props.select} />
      {mode === 'top' ? (
        <>
          <header className={rootCss.top}>
            {renderBrand()}
            {narrow ? (
              <MobileNavigation
                {...menu}
                panel={panel}
                select={props.select}
                quiet={quiet}
                toggle={toggle}
                settings={props.renderSlot('sidebar.settings', { wide: true })}
              />
            ) : (
              <>
                <Navigation variant="top" panel={panel} select={props.select} />
                {panel === null && (
                  <button className={rootCss.presence} onClick={toggle}>
                    <PresenceIcon quiet={quiet} />
                    <span>{quiet ? t('nav.show') : t('nav.hide')}</span>
                  </button>
                )}
                <div className={rootCss.settings}>
                  {props.renderSlot('sidebar.settings', { wide: false })}
                </div>
              </>
            )}
          </header>
          <EnvironmentNotice />
        </>
      ) : (
        <aside className={sidebarCss.sidebar} data-collapsed={collapsed ? '' : undefined}>
          <div className={sidebarCss.head}>
            {collapsed ? (
              <button
                className={sidebarCss.railToggle}
                onClick={() => setCollapsed(false)}
                aria-label={t('nav.expand')}
                aria-expanded={false}
                title={t('nav.expand')}
              >
                <BrandMark size={32} />
                <span className={sidebarCss.railHint}>
                  <PanelToggleIcon collapsed />
                </span>
              </button>
            ) : (
              <>
                {renderBrand()}
                <button
                  className={sidebarCss.collapse}
                  onClick={() => setCollapsed(!collapsed)}
                  aria-label={t('nav.collapse')}
                  aria-expanded={!collapsed}
                  title={t('nav.collapse')}
                >
                  <PanelToggleIcon collapsed={collapsed} />
                </button>
              </>
            )}
          </div>
          {!collapsed && <EnvironmentNotice className={sidebarCss.notice} compact />}
          <Navigation
            className={sidebarCss.nav}
            panel={panel}
            select={props.select}
            variant="rail"
            collapsed={collapsed}
          />
          <div className={sidebarCss.foot}>
            {panel === null && (
              <button
                className={sidebarCss.presence}
                onClick={toggle}
                aria-label={collapsed ? (quiet ? t('nav.show') : t('nav.hide')) : undefined}
                title={collapsed ? (quiet ? t('nav.show') : t('nav.hide')) : undefined}
              >
                <PresenceIcon quiet={quiet} />
                {!collapsed && <span>{quiet ? t('nav.show') : t('nav.hide')}</span>}
              </button>
            )}
            <div className={sidebarCss.settings}>
              {props.renderSlot('sidebar.settings', { wide: !collapsed })}
            </div>
          </div>
        </aside>
      )}
    </div>
  )
}
