import { ReadFeedback } from '../shared/ReadFeedback.js'
import { useEffect, useState } from 'react'
import { useConversationProgress, type ConversationProgressProps } from './ConversationProgress.js'
import { useActivityMandates } from './useActivityMandates.js'
import { markActivitySeen, refreshActivity, useActivity } from './store.js'
import {
  dashboardEvents,
  mandateAttention,
  splitChanges,
  splitConversations,
} from './dashboard-model.js'
import { groupChanges, visibleChanges } from './group-changes.js'
import { AttentionSection } from './AttentionSection.js'
import { FollowupProgress } from './FollowupProgress.js'
import { ChangeList } from './ChangeList.js'
import { ActivityHistory } from './ActivityHistory.js'
import { ActivityPanels } from './ActivityPanels.js'
import { ViewSwitch } from '../shared/ViewSwitch.js'
import { ReadStatus } from '../shared/ReadStatus.js'
import { ShowMore } from '../shared/ShowMore.js'
import page from '../shared/Page.module.css'
import panel from '../shared/Panel.module.css'
import controls from '../shared/Controls.module.css'
import css from './Dashboard.module.css'
import { time } from '../model.js'
import { useAttention } from '../reminders/attention.js'
export type ActivityProps = ConversationProgressProps & {
  visit: (mandate: string, decision: string, execution?: string) => void
  allMandates: () => void
}
const filters = { all: '全部', research: '研究结果', reminder: '提醒' } as const
export function ActivityDashboard(props: ActivityProps) {
  const [refresh, setRefresh] = useState(0),
    [filter, setFilter] = useState<keyof typeof filters>('all'),
    [view, setView] = useState<'recent' | 'history'>(() => {
      try {
        return sessionStorage.getItem('huohuo-activity-view') === 'history' ? 'history' : 'recent'
      } catch {
        return 'recent'
      }
    }),
    [recentLimit, setRecentLimit] = useState(5)
  const notifications = useActivity(),
    mandates = useActivityMandates(),
    conversations = useConversationProgress(props, refresh)
  const attention = useAttention()
  const now = Date.now() / 1000
  const changes = splitChanges(dashboardEvents(mandates.items, notifications.items), now)
  const moreRecent = mandates.hasMoreRecent(now)
  const groups = splitConversations(conversations.rows)
  const visible = changes.recent.filter((r) => filter === 'all' || r.kind === filter)
  const recentGroups = groupChanges(visible),
    shownRecent = visibleChanges(recentGroups, recentLimit)
  const known =
    mandates.at > 0 &&
    !mandates.error &&
    mandates.listComplete &&
    conversations.ready &&
    conversations.complete &&
    !conversations.error
  const shownRecords =
    view === 'recent' ? shownRecent.flatMap((group) => group.rows.flatMap((r) => r.records)) : []
  useEffect(() => {
    try {
      sessionStorage.setItem('huohuo-activity-view', view)
    } catch {}
  }, [view])
  const shownKey = JSON.stringify(shownRecords)
  useEffect(() => {
    if (notifications.loaded && !notifications.error && !notifications.loading)
      markActivitySeen(JSON.parse(shownKey))
  }, [shownKey, notifications.loaded, notifications.error, notifications.loading])
  const manualRefreshing = notifications.refreshing || mandates.refreshing || attention.refreshing
  const reload = () => {
    void refreshActivity(true)
    mandates.refresh()
    attention.refresh()
    setRefresh((n) => n + 1)
  }
  return (
    <main className={`${page.surface} ${controls.controls} ${css.root}`}>
      <div className={css.content}>
        <header className={css.header}>
          <div>
            <h1>动态</h1>
          </div>
          <div className={css.refresh}>
            <small>委托读取于 {time(mandates.at || undefined)}</small>
            <button
              onClick={reload}
              disabled={
                manualRefreshing ||
                (!notifications.loaded && notifications.loading) ||
                (!mandates.at && mandates.loading)
              }
              aria-busy={manualRefreshing}
            >
              刷新动态
            </button>
            <span className={page.srOnly} role="status">
              {manualRefreshing ? '正在刷新动态，保留已有内容。' : ''}
            </span>
          </div>
        </header>
        {(!conversations.connected ||
          conversations.error ||
          (conversations.ready && !conversations.complete)) && (
          <p role="status" className={css.warning}>
            {!conversations.connected
              ? '暂时连不上对话服务，状态可能未更新。'
              : '部分对话与子任务状态还没加载完。'}{' '}
            可点击刷新动态重试。
          </p>
        )}
        {notifications.error && mandates.error ? (
          <ReadFeedback
            error={mandates.error}
            failure={mandates.failure}
            subject="提醒记录和委托研究结果"
            hasData={notifications.loaded && !!mandates.at}
            at={mandates.at}
            retry={reload}
            retrying={manualRefreshing || notifications.loading || mandates.loading}
          />
        ) : notifications.error ? (
          <ReadFeedback
            error={notifications.error}
            failure={notifications.failure}
            subject="提醒记录"
            hasData={notifications.loaded}
            retry={() => void refreshActivity(true)}
            retrying={notifications.loading || notifications.refreshing}
          />
        ) : null}
        {mandates.error && !notifications.error && (
          <ReadFeedback
            error={mandates.error}
            failure={mandates.failure}
            subject="委托研究结果"
            hasData={!!mandates.at}
            at={mandates.at}
            retry={mandates.refresh}
            retrying={mandates.loading || mandates.refreshing}
          />
        )}
        {mandates.at > 0 && !mandates.listComplete && (
          <p className={css.readError} role="status">
            还有部分委托没能加载出来，下面先显示已加载的记录。
          </p>
        )}
        <AttentionSection
          conversations={groups.attention}
          mandates={mandateAttention(mandates.items)}
          items={attention.data?.items}
          certain={!!attention.at && !attention.error && attention.data?.complete === true}
          stale={!!attention.error}
          loading={attention.loading}
          openConversation={props.openConversation}
          visit={props.visit}
        />
        <ViewSwitch
          label="动态视图"
          value={view}
          options={{ recent: '最新变化', history: '历史记录' }}
          onChange={setView}
          className={css.viewTabs}
        />
        <ActivityPanels
          view={view}
          recent={
            <>
              <div className={css.layout}>
                <section className={`${panel.panel} ${css.feed}`} aria-label="最新变化">
                  <div className={css.feedHead}>
                    <div className={page.chips} role="group" aria-label="筛选最新变化">
                      {Object.entries(filters).map(([key, label]) => (
                        <button
                          key={key}
                          aria-pressed={filter === key}
                          onClick={() => {
                            setFilter(key as keyof typeof filters)
                            setRecentLimit(5)
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <ReadStatus
                    loading={
                      (notifications.loading && !notifications.loaded) ||
                      (mandates.loading && !mandates.at)
                    }
                    hasData={visible.length > 0}
                    label="正在加载研究结果与提醒…"
                    compact
                  />
                  <ChangeList groups={shownRecent} visit={props.visit} />
                  {recentGroups.length > recentLimit && (
                    <ShowMore
                      label="查看更多变化"
                      onMore={() => setRecentLimit((n) => n + 5)}
                      remaining={recentGroups.length - recentLimit}
                      unit="项"
                    />
                  )}
                  {!visible.length &&
                    notifications.loaded &&
                    !!mandates.at &&
                    !notifications.error &&
                    !mandates.error && (
                      <div className={css.empty}>
                        <span aria-hidden="true">✓</span>
                        <h3>
                          {moreRecent || !mandates.listComplete
                            ? '已读取范围内，最近 48 小时暂无此类新变化'
                            : filter === 'all'
                              ? '最近 48 小时暂无新变化'
                              : `最近 48 小时暂无${filters[filter]}`}
                        </h3>
                        {filter !== 'all' && (
                          <button onClick={() => setFilter('all')}>查看全部变化</button>
                        )}
                      </div>
                    )}
                  {recentGroups.length <= recentLimit &&
                    filter !== 'reminder' &&
                    mandates.moreFailure && (
                      <ReadFeedback
                        error={mandates.moreFailure.title}
                        failure={mandates.moreFailure}
                        subject="更早的研究记录"
                        hasData={true}
                        retry={() => void mandates.loadMore()}
                        retrying={mandates.moreLoading}
                      />
                    )}
                  {recentGroups.length <= recentLimit &&
                    filter !== 'reminder' &&
                    moreRecent &&
                    !mandates.moreFailure && (
                      <ShowMore
                        label="加载更早的研究记录"
                        loadingLabel="正在加载更早的研究记录…"
                        loading={mandates.moreLoading}
                        disabled={mandates.loading || mandates.refreshing}
                        onMore={() => void mandates.loadMore()}
                      />
                    )}
                </section>
                <FollowupProgress
                  items={mandates.items}
                  loading={mandates.loading}
                  error={mandates.error}
                  readAt={mandates.at}
                  conversations={groups.running}
                  uncertain={groups.uncertain}
                  openConversation={props.openConversation}
                  visit={props.visit}
                  allMandates={props.allMandates}
                />
              </div>
            </>
          }
          history={
            <ActivityHistory
              active={view === 'history'}
              changes={changes.history}
              conversations={groups.history}
              ready={notifications.loaded && !!mandates.at && conversations.ready}
              complete={known && notifications.loaded && !notifications.error}
              error={!!notifications.error || !!mandates.error || conversations.error}
              visit={props.visit}
              openConversation={props.openConversation}
              older={{
                available: mandates.hasMore,
                loading: mandates.moreLoading,
                disabled: mandates.loading || mandates.refreshing,
                failure: mandates.moreFailure,
                load: () => void mandates.loadMore(),
              }}
            />
          }
        />
      </div>
    </main>
  )
}
