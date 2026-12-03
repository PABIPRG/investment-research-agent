import { useEffect, useRef, useState } from 'react'
import type { Config } from '../notifications/model.js'
import { errorText, request } from '../shared/api.js'
import {
  browserPushIssue,
  browserSubscription,
  endpointHash,
  subscribeBrowser,
  UnsupportedPushServiceError,
  type PushDevice,
  type PushSettings,
} from './client.js'

export function useWebPush(config: Config, saved: (next: Config) => void) {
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

  const abortSubscription = () => {
    subscription.current?.abort()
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
      setNotice('此浏览器已订阅。请确认上方浏览器推送渠道和提醒总开关已开启。')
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

  return {
    devices,
    current,
    label,
    setLabel,
    busy,
    loading,
    error,
    notice,
    removeId,
    setRemoveId,
    testId,
    setTestId,
    issue,
    stage,
    cancel,
    abortSubscription,
    refresh,
    subscribe,
    toggle,
    remove,
  }
}
