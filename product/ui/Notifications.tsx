import { StatusTag } from './shared/StatusTag.js'
import { useSnapshot } from './shared/useSnapshot.js'
import { ReadFeedback } from './shared/ReadFeedback.js'
import page from './shared/Page.module.css'
import { ReadStatus } from './shared/ReadStatus.js'
import { useRef, useState } from 'react'
import business from './Business.module.css'
import panel from './shared/Panel.module.css'
import type { EditSection } from './notifications/editor-model.js'
import { notificationDraft, notificationPatch } from './notifications/editor-model.js'
import { ChannelCards } from './notifications/ChannelCards.js'
import notifyCss from './notifications/Channels.module.css'
import { GeneralSettings } from './notifications/GeneralSettings.js'
import { channelLabels, decisionText, deliveryLabels, type Config } from './notifications/model.js'
import { NotificationTestDialog } from './notifications/NotificationTestDialog.js'
import { NotificationTestHistory } from './notifications/NotificationTestHistory.js'
import { NotificationEditor } from './notifications/NotificationEditor.js'
import { WebPushPanel } from './webpush/WebPushPanel.js'
import css from './Query.module.css'
import { errorText, request } from './shared/api.js'
type Receipt = {
  kind?: 'mandate' | 'strategy_signal' | 'evolution_preview' | 'evolution_applied'
  decision_id: string
  mandate_id: string
  signal_id?: string
  strategy_id?: string
  preview_token?: string
  channel: string
  status: string
  decision_detail: string
  message_body?: string
  reason_code: string
  detail: string
  device_results?: { id: string; label: string; status: string; detail: string }[]
}
export function NotificationsPage({
  visit,
}: {
  visit: (mandate: string, decision: string) => void
}) {
  const content = useRef<HTMLDivElement>(null)
  // 列表缩短时保留当前滚动位置。用户回到页首后，恢复内容的自然高度。
  const keepFilterPosition = () => {
    const body = content.current
    const offset = body?.parentElement?.scrollTop ?? 0
    if (body && offset > 0) body.style.minHeight = `calc(100% + ${offset}px)`
  }
  const [section, setSection] = useState<EditSection>(),
    [revision, setRevision] = useState(0),
    [notice, setNotice] = useState(''),
    [testChannel, setTestChannel] = useState<string>(),
    [testRefresh, setTestRefresh] = useState(0),
    [toggling, setToggling] = useState(false),
    [toggleError, setToggleError] = useState('')
  const snapshot = useSnapshot<{ config: Config; rows: Receipt[] }>(
    `notifications:${revision}`,
    async (signal) => {
      const [config, result] = await Promise.all([
        request<Config>('notification-config', undefined, signal),
        request<{ items: Receipt[] }>('notifications', undefined, signal),
      ])
      return { config, rows: result.items }
    },
    { paused: !!section || !!testChannel || toggling, pollMs: () => 60000 },
  )
  const config = snapshot.data?.config,
    rows = snapshot.data?.rows ?? [],
    loading = snapshot.loading,
    error = snapshot.error

  const toggleMaster = async (enabled: boolean) => {
    if (!config || toggling) return
    setToggling(true)
    setToggleError('')
    setNotice('')
    try {
      const draft = { ...notificationDraft(config, 'general'), enabled }
      const next = await request<Config>(
        'notification-config',
        notificationPatch(config, 'general', draft),
      )
      snapshot.replace((old) => (old ? { ...old, config: next } : old))
      setNotice(next.enabled ? '已开启提醒总开关。' : '已关闭提醒总开关，不再发送新提醒。')
    } catch (e) {
      setToggleError(errorText(e))
    } finally {
      setToggling(false)
    }
  }
  const body = (
    <div ref={content} className={notifyCss.content}>
      <header className={`${page.header} ${business.header}`}>
        <div>
          <h1>提醒方式</h1>
        </div>
        <button disabled={loading || snapshot.refreshing} onClick={snapshot.refresh}>
          刷新
        </button>
      </header>
      <ReadStatus
        loading={loading}
        hasData={config !== undefined}
        label="正在加载提醒设置与联系记录…"
      />
      <ReadFeedback
        error={error}
        failure={snapshot.failure}
        notice={notice}
        subject="提醒设置与联系记录"
        hasData={!!config}
        at={snapshot.at}
        retry={snapshot.refresh}
        retrying={loading || snapshot.refreshing}
      />
      {config && (
        <>
          <section className={panel.panel} aria-labelledby="notify-general">
            <div className={panel.head}>
              <h2 id="notify-general">提醒总设置</h2>
              <p>对委托提醒和策略买卖信号生效。</p>
            </div>
            <GeneralSettings
              config={config}
              disabled={loading || !!error}
              toggling={toggling}
              toggleError={toggleError}
              onToggleEnabled={(next) => void toggleMaster(next)}
              onEditSchedule={() => setSection('schedule')}
            />
          </section>
          <section className={panel.panel} aria-labelledby="notify-channels">
            <div className={panel.head}>
              <h2 id="notify-channels">联系渠道</h2>
              <div className={notifyCss.headMeta}>
                <span>
                  已启用 {config.channels.length} / {Object.keys(channelLabels).length} 个渠道
                </span>
                {!config.enabled && <StatusTag tone="warn">总开关已关闭</StatusTag>}
              </div>
            </div>
            <ChannelCards
              config={config}
              beforeFilter={keepFilterPosition}
              disabled={loading || !!error}
              onConfigure={(next) => setSection(next)}
              onTest={(channel) => setTestChannel(channel)}
            />
          </section>
        </>
      )}
      {section === 'webpush' && config && (
        <WebPushPanel
          changed={() => setTestRefresh((n) => n + 1)}
          config={config}
          close={() => setSection(undefined)}
          saved={(next) => snapshot.replace((old) => (old ? { ...old, config: next } : old))}
        />
      )}
      {section && section !== 'webpush' && config && (
        <NotificationEditor
          key={section}
          section={section}
          config={config}
          close={() => setSection(undefined)}
          saved={(next, title) => {
            snapshot.replace((old) => (old ? { ...old, config: next } : old))
            setSection(undefined)
            setNotice(`已保存${title}。`)
          }}
        />
      )}
      {testChannel && config && (
        <NotificationTestDialog
          key={testChannel}
          channel={testChannel}
          config={config}
          changed={() => setTestRefresh((n) => n + 1)}
          close={() => {
            setTestChannel(undefined)
            setTestRefresh((n) => n + 1)
          }}
        />
      )}
      <section className={`${panel.panel} ${panel.stack}`} aria-labelledby="notify-records">
        <div className={panel.head}>
          <h2 id="notify-records">记录</h2>
        </div>
        <NotificationTestHistory refresh={revision + testRefresh} pageFailed={!!error} />
        {config && (
          <details className={css.section}>
            <summary>联系与回访记录 · {rows.length} 条</summary>
            {config && !error && !rows.length && <p className={business.note}>尚无投递记录。</p>}
            {rows.map((row) => (
              <article key={`${row.decision_id}:${row.channel}`} className={css.evidence}>
                <h3>
                  {channelLabels[row.channel]} · {deliveryLabels[row.status] || '状态待核对'}
                </h3>
                <p>{row.message_body || decisionText(row.decision_detail, row.reason_code)}</p>
                {row.channel === 'webpush' && (
                  <>
                    <p>{row.detail}</p>
                    {row.device_results?.map((device) => (
                      <p key={device.id}>
                        {device.label} · {deliveryLabels[device.status] || '状态待核对'}
                      </p>
                    ))}
                  </>
                )}
                <button onClick={() => visit(row.mandate_id, row.decision_id)}>查看这次提醒</button>
              </article>
            ))}
          </details>
        )}
      </section>
    </div>
  )
  return (
    <main
      className={`${page.surface} ${business.page}`}
      onScroll={(event) => {
        if (event.currentTarget.scrollTop <= 0) content.current?.style.removeProperty('min-height')
      }}
    >
      {body}
    </main>
  )
}
