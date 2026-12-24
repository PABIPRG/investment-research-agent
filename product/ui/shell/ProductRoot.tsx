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
import { useVisibleViewport } from './useVisibleViewport.js'
import { navigationMode } from './navigation-preference.js'
import {
  IconPanelLeftOutlineRegular,
  IconNewChatOutlineRegular,
  IconClockOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { History, SidebarHistory, useChatHistory } from './History.js'
import { beginWelcomeTransition } from './welcome-transition.js'
import { PresenceIcon } from './NavIcons.js'
import { parseProductLink } from '../navigation.js'
export function ProductRoot(props: ChatRuntime & Actions) {
  const t = useText()
  const { quiet, toggle } = useQuiet()
  const narrow = useNarrowViewport()
  const [collapsed, setCollapsed] = useSidebarCollapse()
  const { position } = useNavigationPosition()
  const mode = navigationMode(position, narrow, collapsed)
  const menu = useNavigationMenu(narrow)
  useVisibleViewport(menu.open)
  const panel = props.usePanelInfo((s) => s.activePanelId),
    list = props.useSessions((s) => s),
    workspaces = props.useWorkspaces((s) => s)
  const [startFailed, setStartFailed] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [recentOpen, setRecentOpen] = useState(true)
  useEffect(() => {
    if (mode !== 'top') setShowHistory(false)
  }, [mode])
  useEffect(() => setStartFailed(false), [panel, workspaces.items.length])
  const history = useChatHistory(list, workspaces, props)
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
  const start = () => {
    const dock = document.querySelector<HTMLElement>(
      '[data-huohuo-conversation][data-view="chat"][data-arrival="false"] [data-huohuo-companion]',
    )
    if (dock && getComputedStyle(dock).visibility !== 'hidden')
      beginWelcomeTransition(dock.getBoundingClientRect())
    setStartFailed(false)
    void props.start().catch(() => {
      setStartFailed(true)
      props.select(null)
      document.querySelector<HTMLInputElement>('[data-huohuo-chat-body] form input')?.focus()
    })
  }
  const newChat = (
    <button
      className={sidebarCss.newChat}
      aria-label={t('chat.new')}
      title={t('chat.new')}
      onClick={start}
    >
      <IconNewChatOutlineRegular size={16} />
      {mode === 'wide' && t('chat.new')}
    </button>
  )
  const allHistory = (
    <button
      className={sidebarCss.history}
      aria-label={t('chat.history')}
      title={t('chat.history')}
      aria-haspopup="dialog"
      onClick={() => setShowHistory(true)}
    >
      <IconClockOutlineRegular size={16} />
    </button>
  )
  const renderBrand = () => (
    <a
      className={rootCss.brand}
      href="#"
      aria-label={t('brand.home')}
      onClick={(e) => {
        e.preventDefault()
        start()
      }}
    >
      <HeaderMark />
      <span className={rootCss.wordmark}>
        <strong>{t('brand.name')}</strong>
      </span>
    </a>
  )
  return (
    <div className={rootCss.root} data-huohuo-navigation="1.4-r1">
      <GlobalCompanion
        panel={panel}
        select={props.select}
        mobileHeader={
          narrow
            ? (reminders) => (
                <header className={rootCss.top}>
                  {renderBrand()}
                  {reminders}
                  <div className={sidebarCss.topActions}>
                    {newChat}
                    {allHistory}
                  </div>
                  <MobileNavigation
                    {...menu}
                    panel={panel}
                    select={props.select}
                    quiet={quiet}
                    toggle={toggle}
                    settings={props.renderSlot('sidebar.settings', { wide: true })}
                  />
                </header>
              )
            : undefined
        }
      />
      {mode === 'top' ? (
        <>
          {!narrow && (
            <header className={rootCss.top}>
              {renderBrand()}
              <div className={sidebarCss.topActions}>
                {newChat}
                {allHistory}
              </div>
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
            </header>
          )}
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
                  <IconPanelLeftOutlineRegular size={16} />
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
                  <IconPanelLeftOutlineRegular size={16} />
                </button>
              </>
            )}
          </div>
          {newChat}
          <div className={sidebarCss.scroll}>
            <Navigation
              className={sidebarCss.nav}
              panel={panel}
              select={props.select}
              variant="rail"
              collapsed={collapsed}
              sessionSelected={
                !collapsed &&
                recentOpen &&
                history.recent.some((row) => row.id === history.selected)
              }
            />
            <SidebarHistory
              history={history}
              collapsed={collapsed}
              active={panel === null}
              expanded={!collapsed && recentOpen}
              toggle={() => {
                if (collapsed) setCollapsed(false)
                setRecentOpen(collapsed || !recentOpen)
              }}
            />
          </div>
          <div className={sidebarCss.foot}>
            {!collapsed && <EnvironmentNotice className={sidebarCss.notice} compact />}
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
      {startFailed && panel === null && (
        <div role="alert" className={rootCss.startFailure}>
          {t('chat.folderError')}
          <button type="button" onClick={() => setStartFailed(false)}>
            {t('common.close')}
          </button>
        </div>
      )}
      {mode === 'top' && showHistory && (
        <History history={history} close={() => setShowHistory(false)} />
      )}
      {history.renameDialog}
    </div>
  )
}
