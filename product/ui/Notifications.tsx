import { useSnapshot } from './shared/useSnapshot.js'
import { ReadFeedback } from './shared/ReadFeedback.js'
import page from './shared/Page.module.css'
import { ReadStatus } from './shared/ReadStatus.js'
import { useState } from 'react'
import business from './Business.module.css'
import panel from './shared/Panel.module.css'
import type { EditSection } from './notifications/editor-model.js'
import { channelLabels, decisionText, deliveryLabels, type Config } from './notifications/model.js'
import { NotificationTestDialog } from './notifications/NotificationTestDialog.js'
import { NotificationTestHistory } from './notifications/NotificationTestHistory.js'
import { NotificationEditor } from './notifications/NotificationEditor.js'
import css from './Query.module.css'
import { request } from './shared/api.js'
import { TableCols, tableMinWidth, type ColKind } from './shared/TableCols.js'
const channelCols: ColKind[] = ['entity', 'metric', 'wide', 'compact']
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
}
export function NotificationsPage({
  visit,
}: {
  visit: (mandate: string, decision: string) => void
}) {
  const [section, setSection] = useState<EditSection>(),
    [revision, setRevision] = useState(0),
    [notice, setNotice] = useState(''),
    [testChannel, setTestChannel] = useState<string>(),
    [testRefresh, setTestRefresh] = useState(0)
  const snapshot = useSnapshot<{ config: Config; rows: Receipt[] }>(
    `notifications:${revision}`,
    async (signal) => {
      const [config, result] = await Promise.all([
        request<Config>('notification-config', undefined, signal),
        request<{ items: Receipt[] }>('notifications', undefined, signal),
      ])
      return { config, rows: result.items }
    },
    { paused: !!section || !!testChannel, pollMs: () => 60000 },
  )
  const config = snapshot.data?.config,
    rows = snapshot.data?.rows ?? [],
    loading = snapshot.loading,
    error = snapshot.error
  return (
    <main className={`${page.surface} ${business.page}`}>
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
            <div className={panel.row}>
              <div>
                <span>提醒</span>
                <span className={panel.badge} data-tone={config.enabled ? 'active' : 'muted'}>
                  {config.enabled ? '已开启' : '已关闭'}
                </span>
              </div>
              <button disabled={!!error} onClick={() => setSection('general')}>
                调整总开关
              </button>
            </div>
            <div className={panel.row}>
              <div>
                <span>静默时间</span>
                <b>
                  {config.quiet_hours
                    ? `${config.quiet_hours.start}–${config.quiet_hours.end}`
                    : '未设置'}
                </b>
              </div>
              <button disabled={!!error} onClick={() => setSection('schedule')}>
                调整时间
              </button>
            </div>
          </section>
          <section className={panel.panel} aria-labelledby="notify-channels">
            <div className={panel.head}>
              <h2 id="notify-channels">联系渠道</h2>
            </div>
            <div className={`${business.tableWrap} ${panel.bleed}`}>
              <table className={business.table} style={{ minWidth: tableMinWidth(channelCols) }}>
                <TableCols cols={channelCols} />
                <thead>
                  <tr>
                    {['渠道', '状态', '适用范围', '操作'].map((label) => (
                      <th key={label}>{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(channelLabels).map(([key, label]) => (
                    <tr key={key}>
                      <td>
                        <strong>{label}</strong>
                      </td>
                      <td>
                        {(() => {
                          const enabled = config.channels.includes(key)
                          const configured = key === 'app' || !!config.external[key]?.configured
                          const tone = !enabled ? 'muted' : configured ? 'active' : 'warn'
                          const label = !enabled
                            ? '未启用'
                            : key === 'app'
                              ? '已启用'
                              : configured
                                ? '配置已保存'
                                : '待补充配置'
                          return (
                            <span className={panel.badge} data-tone={tone}>
                              {label}
                            </span>
                          )
                        })()}
                        {!config.enabled && config.channels.includes(key) && (
                          <small>受总开关关闭影响</small>
                        )}
                      </td>
                      <td>{key === 'app' ? '应用内提醒及证据回访' : '按全局配置发送提醒'}</td>
                      <td>
                        <button
                          aria-label={`配置${label}`}
                          disabled={loading || !!error}
                          onClick={() => setSection(key as EditSection)}
                        >
                          配置
                        </button>
                        <button
                          aria-label={`测试${label}提醒`}
                          disabled={
                            loading ||
                            !!error ||
                            !config.enabled ||
                            !config.channels.includes(key) ||
                            (key !== 'app' && !config.external[key]?.configured)
                          }
                          onClick={() => setTestChannel(key)}
                        >
                          发送测试提醒
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
      {section && config && (
        <NotificationEditor
          key={section}
          section={section}
          config={config}
          close={() => setSection(undefined)}
          saved={(next) => {
            snapshot.replace((old) => (old ? { ...old, config: next } : old))
            setSection(undefined)
            setNotice('修改已保存。')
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
                <button onClick={() => visit(row.mandate_id, row.decision_id)}>查看这次提醒</button>
              </article>
            ))}
          </details>
        )}
      </section>
    </main>
  )
}
