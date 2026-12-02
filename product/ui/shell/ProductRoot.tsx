import { GlobalCompanion } from '../reminders/GlobalCompanion.js'
import { useEffect, useRef, useState } from 'react'
import type { ChatRuntime } from '../dsh-face.js'
import { historyRows } from '../history.js'
import css from './Root.module.css'
import type { Actions } from './types.js'
import { HeaderMark } from './HeaderMark.js'
import { Navigation } from './Navigation.js'
import { MobileNavigation } from './MobileNavigation.js'
import { useHeaderFit, useNavigationMenu } from './useNavigationMenu.js'
import { useQuiet } from './useQuiet.js'

import { EnvironmentNotice } from './EnvironmentNotice.js'
import { parseProductLink } from '../navigation.js'
export function ProductRoot(props: ChatRuntime & Actions) {
  const { quiet, toggle } = useQuiet()
  const header = useRef<HTMLElement>(null),
    brand = useRef<HTMLAnchorElement>(null),
    measure = useRef<HTMLDivElement>(null)
  const menu = useNavigationMenu(useHeaderFit(header, brand, measure))
  const panel = props.usePanelInfo((s) => s.activePanelId),
    list = props.useSessions((s) => s),
    workspaces = props.useWorkspaces((s) => s)
  const selected = list.ids.find((id) => (list.byId[id]?.retainedBy?.mainView ?? 0) > 0),
    started = useRef(false)
  const [requestedSession, requestSession] = useState(
    () => parseProductLink(window.location.hash)?.session,
  )
  useEffect(() => {
    document.documentElement.dataset.huohuoPanel = panel ?? 'chat'
    return () => {
      delete document.documentElement.dataset.huohuoPanel
    }
  }, [panel])
  useEffect(() => {
    const navigate = (event: Event) => requestSession((event as CustomEvent<string>).detail)
    window.addEventListener('huohuo-session-view', navigate)
    return () => window.removeEventListener('huohuo-session-view', navigate)
  }, [])
  useEffect(() => {
    if (!requestedSession || list.phase !== 'ready' || workspaces.phase !== 'ready') return
    // DSH 的会话控制器在投影就绪后才能 retain 已有会话，冷启动入口也走同一边界。
    started.current = true
    props.openHistory(requestedSession)
    requestSession(undefined)
  }, [requestedSession, list.phase, workspaces.phase])
  useEffect(() => {
    if (list.phase !== 'ready' || workspaces.phase !== 'ready' || started.current) return
    if (parseProductLink(window.location.hash)) {
      started.current = true
      return
    }
    if (selected && list.byId[selected]?.blank) {
      started.current = true
      return
    }
    if (selected || historyRows(list, workspaces.archivedSessionIds).length) {
      started.current = true
      props.start()
    }
    // 空安装由 DSH 初始化默认会话，避免抢占正在进行的导航。
  }, [list.phase, workspaces.phase, selected])
  return (
    <div className={css.root} data-huohuo-navigation="1.4-r1">
      <GlobalCompanion panel={panel} select={props.select} />
      <header ref={header} className={css.top} data-fit={menu.fit}>
        <div ref={measure} className={css.measure} aria-hidden="true">
          <Navigation panel={panel} select={props.select} variant="measure" />
          {panel === null && (
            <span className={css.presence} data-measure-presence>
              {quiet ? '显示对话火火' : '隐藏对话火火'}
            </span>
          )}
          <span className={css.measureSettings} />
        </div>
        <a
          ref={brand}
          className={css.brand}
          href="#"
          aria-label="火火，回到对话"
          onClick={(e) => {
            e.preventDefault()
            props.select(null)
          }}
        >
          <HeaderMark />
          <span className={css.wordmark}>
            <strong>火火</strong>
            <small>投研智能体</small>
          </span>
        </a>
        {menu.compact ? (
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
            <Navigation panel={panel} select={props.select} />
            {panel === null && (
              <button
                className={css.presence}
                onClick={toggle}
                aria-label={quiet ? '显示对话火火' : '隐藏对话火火'}
                title={menu.fit === 'tight' ? (quiet ? '显示对话火火' : '隐藏对话火火') : undefined}
              >
                {menu.fit === 'tight' ? (
                  <PresenceIcon quiet={quiet} />
                ) : quiet ? (
                  '显示对话火火'
                ) : (
                  '隐藏对话火火'
                )}
              </button>
            )}
            <div className={css.settings}>
              {props.renderSlot('sidebar.settings', { wide: false })}
            </div>
          </>
        )}
      </header>
      <EnvironmentNotice />
    </div>
  )
}

function PresenceIcon({ quiet }: { quiet: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none">
      <path
        d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.8" />
      {quiet && (
        <path d="M4 4l16 16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      )}
    </svg>
  )
}
