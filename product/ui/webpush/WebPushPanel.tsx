import { useEffect, useRef, useState } from 'react'
import { DetailPanel } from '../DetailPanel.js'
import { request, errorText } from '../shared/api.js'
import type { Config } from '../notifications/model.js'
import { NotificationTestDialog } from '../notifications/NotificationTestDialog.js'
import { WebPushError } from './WebPushError.js'
import {
  browserPushIssue,
  browserSubscription,
  endpointHash,
  subscribeBrowser,
  UnsupportedPushServiceError,
  type PushDevice,
  type PushSettings,
} from './client.js'
import form from '../Form.module.css'
import panel from '../shared/Panel.module.css'
export function WebPushPanel({
  config,
  close,
  saved,
  changed,
}: {
  config: Config
  close(): void
  saved(config: Config): void
  changed(): void
}) {
  const [devices, setDevices] = useState<PushDevice[]>([]),
    [current, setCurrent] = useState(''),
    [label, setLabel] = useState('我的浏览器')
  const [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState<string | Error>(''),
    [notice, setNotice] = useState('')
  const [removeId, setRemoveId] = useState(''),
    [testId, setTestId] = useState('')
  const [issue, setIssue] = useState(browserPushIssue),
    [stage, setStage] = useState('')
  const subscription = useRef<AbortController>(),
    lifetime = useRef(new AbortController())
  const cancel = () => {
    subscription.current?.abort()
    subscription.current = undefined
    setBusy(false)
    setLoading(false)
    setStage('')
    setNotice('已取消等待。若已开始保存，请刷新核对设备状态。')
  }
  const exit = () => {
    subscription.current?.abort()
    close()
  }
  async function refresh(signal = lifetime.current.signal) {
    setLoading(true)
    setError('')
    try {
      const settings = await request<PushSettings>('webpush', undefined, signal)
      signal.throwIfAborted()
      setDevices(settings.devices)
      const local = await browserSubscription(signal)
      const hash = local ? await endpointHash(local.endpoint) : ''
      signal.throwIfAborted()
      setCurrent(hash)
      setIssue(browserPushIssue())
      const next = await request<Config>('notification-config', undefined, signal)
      signal.throwIfAborted()
      saved(next)
    } catch (e) {
      if (!signal.aborted) setError(errorText(e))
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }
  useEffect(() => {
    lifetime.current = new AbortController()
    void refresh()
    return () => {
      lifetime.current.abort()
      subscription.current?.abort()
    }
  }, [])
  async function subscribe() {
    const controller = new AbortController()
    subscription.current = controller
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await subscribeBrowser(
        label,
        devices.some((device) => device.endpoint_hash === current && device.status === 'expired'),
        { signal: controller.signal, onStage: setStage },
      )
      controller.signal.throwIfAborted()
      setNotice('此浏览器已订阅。请确认浏览器推送渠道和提醒总开关已开启。')
      await refresh(controller.signal)
    } catch (e) {
      if (!controller.signal.aborted && subscription.current === controller) {
        setError(e instanceof UnsupportedPushServiceError ? e : errorText(e))
        setIssue(browserPushIssue())
      }
    } finally {
      if (subscription.current === controller) {
        subscription.current = undefined
        setBusy(false)
        setStage('')
      }
    }
  }
  async function toggle() {
    setBusy(true)
    setError('')
    setNotice('')
    const channels = config.channels.includes('webpush')
      ? config.channels.filter((key) => key !== 'webpush')
      : [...config.channels, 'webpush']
    if (!channels.length) channels.push('app')
    try {
      const next = await request<Config>('notification-config', {
        expected_revision: config.revision,
        enabled: config.enabled,
        channels,
        timezone: config.timezone,
        quiet_hours: config.quiet_hours,
        external: {},
      })
      saved(next)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  async function remove(device: PushDevice) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await request('webpush-command', {
        operation: 'remove',
        id: device.id,
        expected_revision: device.revision,
      })
      setRemoveId('')
      if (device.endpoint_hash === current) {
        try {
          await (await browserSubscription())?.unsubscribe()
        } catch {
          setNotice('设备已从火火移除；浏览器本地订阅清理失败，可在网站设置中撤销通知权限。')
        }
      }
      setNotice((previous) => previous || '设备已移除，不再向它提交新提醒；已在途的消息无法撤回。')
      await refresh()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const active = devices.filter((device) => device.status === 'active')
  const registered = active.some((device) => device.endpoint_hash === current)
  const enabled = config.channels.includes('webpush')
  if (testId)
    return (
      <NotificationTestDialog
        channel="webpush"
        subscriptionId={testId}
        config={config}
        close={() => {
          setTestId('')
          void refresh()
        }}
        changed={changed}
      />
    )
  return (
    <DetailPanel compact title="浏览器推送" close={exit}>
      <div className={form.form}>
        {error && <WebPushError error={error} close={exit} />}
        {notice && <p role="status">{notice}</p>}
        {loading && <p role="status">正在核对设备订阅…</p>}
        {stage && (
          <p role="status">
            {stage} <button onClick={cancel}>取消等待</button>
          </p>
        )}
        <section className={form.group}>
          <div className={panel.row}>
            <h3>此浏览器</h3>
            <span className={panel.badge} data-tone={registered && !issue ? 'active' : 'muted'}>
              {registered ? (issue ? '订阅已保存 · 权限待处理' : '已订阅') : '未订阅'}
            </span>
          </div>
          {issue && <p role="status">{issue}</p>}
          {!registered && (
            <label>
              设备名称
              <input
                maxLength={80}
                value={label}
                disabled={busy}
                onChange={(event) => setLabel(event.target.value)}
              />
            </label>
          )}
          <div className={form.actions}>
            {!registered && (
              <button
                data-variant="primary"
                disabled={busy || loading || !!issue}
                onClick={() => void subscribe()}
              >
                {busy ? '正在启用…' : '启用此浏览器'}
              </button>
            )}
            <button disabled={busy || loading} onClick={() => void refresh()}>
              刷新状态
            </button>
          </div>
        </section>
        <section className={form.group}>
          <div className={panel.row}>
            <h3>推送渠道</h3>
            <span className={panel.badge} data-tone={enabled ? 'active' : 'muted'}>
              {enabled ? '已启用' : '未启用'}
            </span>
          </div>
          {!config.enabled && (
            <p role="status">提醒总开关已关闭。请在「提醒方式」开启后接收提醒。</p>
          )}
          <button
            disabled={busy || loading || (!enabled && !active.length)}
            onClick={() => void toggle()}
          >
            {enabled ? '停用浏览器推送' : '启用浏览器推送渠道'}
          </button>
        </section>
        <section className={form.group}>
          <h3>接收设备 · {active.length}</h3>
          {!loading && !devices.length && <p>尚无设备订阅。</p>}
          {devices.map((device) => (
            <article key={device.id} className={panel.stack}>
              <div className={panel.row}>
                <strong>
                  {device.label}
                  {device.endpoint_hash === current ? ' · 此浏览器' : ''}
                </strong>
                <span
                  className={panel.badge}
                  data-tone={device.status === 'active' ? 'active' : 'muted'}
                >
                  {device.status === 'active'
                    ? '已订阅'
                    : device.status === 'expired'
                      ? '订阅已失效'
                      : '已移除'}
                </span>
              </div>
              <span className={form.hint}>{device.origin}</span>
              {device.status === 'active' && (
                <div className={form.actions}>
                  <button
                    disabled={busy || !enabled || !config.enabled}
                    onClick={() => setTestId(device.id)}
                  >
                    测试此设备
                  </button>
                  {removeId !== device.id ? (
                    <button disabled={busy} onClick={() => setRemoveId(device.id)}>
                      移除设备
                    </button>
                  ) : (
                    <>
                      <button
                        data-variant="danger"
                        disabled={busy}
                        onClick={() => void remove(device)}
                      >
                        确认移除
                      </button>
                      <button disabled={busy} onClick={() => setRemoveId('')}>
                        取消
                      </button>
                    </>
                  )}
                </div>
              )}
            </article>
          ))}
        </section>
        <p className={form.hint}>
          关闭页面后仍可接收。火火后台须保持运行，送达受设备、网络和系统通知设置影响。通知显示简短提示，点击后查看详情。
        </p>
      </div>
    </DetailPanel>
  )
}
