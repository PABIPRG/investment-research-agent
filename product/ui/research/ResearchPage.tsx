import { useRef, useState } from 'react'
import business from '../Business.module.css'
import { MandatesPanel } from '../Mandates.js'
import cards from '../mandates/Cards.module.css'
import read from '../mandates/MandateReadState.module.css'
import { useMandates } from '../mandates/useMandates.js'
import { time } from '../model.js'
import page from '../shared/Page.module.css'
import { ViewPanels } from '../shared/ViewPanels.js'
import { ViewSwitch } from '../shared/ViewSwitch.js'
import { QueryPanel } from './QueryPage.js'
import { useOnceQueries } from './useOnceQueries.js'

export function ResearchPage({ goChat }: { goChat: () => void }) {
  const [view, setView] = useState<'ongoing' | 'once'>('ongoing')
  const [visitedOnce, setVisitedOnce] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const mandates = useMandates()
  const once = useOnceQueries(visitedOnce, headingRef)
  const pendingBaseline = mandates.items.filter(
    (x) => !x.baseline && x.requires_comparison_baseline !== false,
  ).length
  const ongoingRefreshing = mandates.refreshing
  const onceRefreshing = once.list.refreshing
  const isOngoing = view === 'ongoing'
  const refreshing = isOngoing ? ongoingRefreshing : onceRefreshing
  const refreshDisabled = isOngoing
    ? mandates.loading || mandates.refreshing || mandates.busy
    : once.list.loading || once.list.refreshing
  const onRefresh = isOngoing ? mandates.refreshNow : once.list.refresh

  return (
    <main className={`${page.surface} ${business.page} ${cards.page}`}>
      <header className={`${page.header} ${business.header}`}>
        <div>
          <h1 ref={headingRef} tabIndex={-1}>
            我的委托
          </h1>
        </div>
        <div className={business.tools}>
          {isOngoing ? (
            mandates.loaded ? (
              <small className={business.note}>
                {mandates.items.filter((x) => x.mandate.status === 'tracking').length} 项跟踪
                {pendingBaseline > 0 && ` · ${pendingBaseline} 项待建立研究基准`}
              </small>
            ) : mandates.loading ? (
              <div className={read.summary} aria-hidden="true">
                <span className={read.bar} />
              </div>
            ) : (
              <small className={business.note}>委托记录暂时无法读取</small>
            )
          ) : (
            <small className={business.note}>
              {once.list.at
                ? `最近读取 ${time(once.list.at)}`
                : once.list.error
                  ? '研究记录暂时无法读取'
                  : '正在读取研究记录'}
            </small>
          )}
          <button onClick={onRefresh} disabled={refreshDisabled} aria-busy={refreshing}>
            <span
              className={read.refreshIcon}
              data-refreshing={refreshing || undefined}
              aria-hidden="true"
            >
              <svg viewBox="0 0 24 24">
                <path d="M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-2l2 3M4 16l2 3a7 7 0 0 0 12-2" />
              </svg>
            </span>
            刷新记录
          </button>
          <span className={page.srOnly} role="status">
            {refreshing ? '正在更新，你可以继续查看当前内容。' : ''}
          </span>
        </div>
      </header>
      <ViewSwitch
        label="研究记录类型"
        value={view}
        options={{ ongoing: '持续跟进', once: '一次性研究' }}
        onChange={(next) => {
          if (next === 'once') setVisitedOnce(true)
          setView(next)
        }}
      />
      <ViewPanels
        active={view}
        panelAttr="data-research-panel"
        items={[
          { key: 'ongoing', content: <MandatesPanel model={mandates} goChat={goChat} /> },
          {
            key: 'once',
            content: visitedOnce ? (
              <QueryPanel once={once} goChat={goChat} headingRef={headingRef} />
            ) : null,
          },
        ]}
      />
    </main>
  )
}
