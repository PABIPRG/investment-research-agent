import { useId, useState } from 'react'
import { DetailPanel } from '../DetailPanel.js'
import css from '../Form.module.css'
import { FieldGroup } from '../shared/FieldGroup.js'
import page from '../shared/Page.module.css'
import { errorText, request } from '../shared/api.js'
import { ChannelFields } from './ChannelFields.js'
import notifyCss from './Editor.module.css'
import {
  hasNotificationChanges,
  notificationDraft,
  notificationIssue,
  notificationPatch,
  type EditSection,
  type NotificationDraft,
} from './editor-model.js'
import { channelLabels, type Config } from './model.js'

const QUIET_PRESETS = [
  { label: '夜间 22:00–08:00', start: '22:00', end: '08:00' },
  { label: '深夜 23:00–07:00', start: '23:00', end: '07:00' },
  { label: '全天静默', start: '00:00', end: '00:00' },
]

function quietSummary(timezone: string, start: string, end: string) {
  const tz = timezone === 'Asia/Shanghai' ? '北京时间' : timezone
  if (!start || !end) return `${tz}：请选择开始与结束时间。`
  if (start === end) return `${tz}：开始与结束相同，表示全天静默。`
  if (start > end) return `${tz}：每晚 ${start} 至次日 ${end} 暂缓发送提醒。`
  return `${tz}：每日 ${start} 至 ${end} 暂缓发送提醒。`
}

export function NotificationEditor({
  config,
  section,
  close,
  saved,
}: {
  config: Config
  section: EditSection
  close: () => void
  saved: (config: Config, title: string) => void
}) {
  const formId = useId()
  const [draft, setDraft] = useState(() => notificationDraft(config, section))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const change = (patch: Partial<NotificationDraft>) => {
    setDraft((old) => ({ ...old, ...patch }))
    setError('')
  }

  const title =
    section === 'general'
      ? '提醒总开关'
      : section === 'schedule'
        ? '静默时间'
        : `${channelLabels[section]}设置`

  const issue = notificationIssue(config, section, draft)
  const dirty = hasNotificationChanges(config, section, draft)
  const clearing = !!draft.external.clear

  const save = async () => {
    if (issue || !dirty) {
      if (issue) setError(issue)
      return
    }
    setBusy(true)
    setError('')
    try {
      const next = await request<Config>(
        'notification-config',
        notificationPatch(config, section, draft),
      )
      saved(next, title)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const footerHint = clearing
    ? '保存后将清除凭据并停用此渠道'
    : !dirty
      ? '暂无未保存的修改'
      : section === 'schedule'
        ? '仅调整静默时间，不影响渠道与总开关'
        : section === 'general'
          ? draft.enabled
            ? '开启后将按已确认约定发送提醒'
            : '关闭后阻止新发送，在途消息无法撤回'
          : '保存后立即生效，不会发送测试消息'

  return (
    <DetailPanel
      compact
      title={title}
      close={() => {
        if (!busy) close()
      }}
      footer={
        <div className={notifyCss.footerBar}>
          <span className={notifyCss.footerHint}>{footerHint}</span>
          <div className={notifyCss.footerActions}>
            <button type="button" disabled={busy} onClick={close}>
              取消
            </button>
            <button
              type="submit"
              form={formId}
              data-variant={clearing ? 'danger' : 'primary'}
              disabled={busy || !dirty || !!issue}
            >
              {busy ? '保存中…' : clearing ? '确认清除并停用' : '保存设置'}
            </button>
          </div>
        </div>
      }
    >
      <form
        id={formId}
        className={`${css.form} ${notifyCss.editorForm}`}
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        {error && (
          <p role="alert" className={notifyCss.noticeBanner} data-tone="danger">
            {error}
          </p>
        )}
        {issue && (
          <p role="status" className={notifyCss.noticeBanner} data-tone="warn">
            {issue}
          </p>
        )}

        <fieldset disabled={busy}>
          {section === 'general' ? (
            <label className={notifyCss.switchCard} data-checked={draft.enabled}>
              <span className={notifyCss.switchCopy}>
                <strong>允许火火按已确认约定发送提醒</strong>
                <span>
                  关闭后阻止尚未开始的发送，已交给渠道的消息无法撤回；各项委托约定仍保留。
                </span>
              </span>
              <input
                type="checkbox"
                role="switch"
                className={notifyCss.switchInput}
                checked={draft.enabled}
                onChange={(e) => change({ enabled: e.target.checked })}
              />
            </label>
          ) : section === 'schedule' ? (
            <>
              <label className={notifyCss.switchCard} data-checked={draft.quiet}>
                <span className={notifyCss.switchCopy}>
                  <strong>开启每日静默时段</strong>
                  <span>静默时段内新触发的提醒将顺延至时段结束后发送。</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  className={notifyCss.switchInput}
                  checked={draft.quiet}
                  onChange={(e) => change({ quiet: e.target.checked })}
                />
              </label>

              {draft.quiet && (
                <FieldGroup
                  title="时段范围"
                  hint={quietSummary(config.timezone, draft.start, draft.end)}
                >
                  <div className={css.grid}>
                    <label>
                      <span className={notifyCss.fieldLabel}>开始时间</span>
                      <input
                        type="time"
                        required
                        value={draft.start}
                        onChange={(e) => change({ start: e.target.value })}
                      />
                    </label>
                    <label>
                      <span className={notifyCss.fieldLabel}>结束时间</span>
                      <input
                        type="time"
                        required
                        value={draft.end}
                        onChange={(e) => change({ end: e.target.value })}
                      />
                    </label>
                  </div>
                  <div className={page.chips} role="group" aria-label="常用静默时段">
                    {QUIET_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        aria-pressed={draft.start === preset.start && draft.end === preset.end}
                        onClick={() => change({ start: preset.start, end: preset.end })}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </FieldGroup>
              )}
            </>
          ) : (
            <ChannelFields section={section} config={config} draft={draft} change={change} />
          )}
        </fieldset>
      </form>
    </DetailPanel>
  )
}
