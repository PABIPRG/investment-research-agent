import { request } from '../shared/api.js'
export type PushDevice = {
  id: string
  revision: number
  label: string
  origin: string
  endpoint_hash: string
  status: 'active' | 'removed' | 'expired'
  created_at: number
  updated_at: number
}
export type PushSettings = { public_key: string | null; devices: PushDevice[]; enabled: boolean }
export class UnsupportedPushServiceError extends Error {
  readonly hostname: string | undefined
  constructor(endpoint: string) {
    super('这个浏览器暂时无法启用通知')
    this.name = 'UnsupportedPushServiceError'
    try {
      this.hostname = new URL(endpoint).hostname
    } catch {
      this.hostname = undefined
    }
  }
}
const scope = '/huohuo/webpush/'
export function browserPushIssue(): string {
  if (!window.isSecureContext) return '浏览器推送需要 HTTPS，或在本机地址访问。'
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  if (
    ios &&
    !matchMedia('(display-mode: standalone)').matches &&
    !(navigator as Navigator & { standalone?: boolean }).standalone
  )
    return '请先在浏览器分享菜单选择“添加到主屏幕”，再从主屏幕打开火火并启用推送。'
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    return '此浏览器暂不支持 Web Push，请使用支持推送的浏览器。'
  if (Notification.permission === 'denied')
    return '此浏览器已拒绝通知。请在网站权限设置中允许通知，然后重新打开本页。'
  return ''
}
function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}
export async function endpointHash(endpoint: string): Promise<string> {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint))),
    (b) => b.toString(16).padStart(2, '0'),
  ).join('')
}
/** Bound browser operations that cannot themselves be aborted; late results are ignored. */
export function waitForPushStep<T>(
  run: () => PromiseLike<T>,
  signal: AbortSignal | undefined,
  timeout: number,
  message: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    signal?.throwIfAborted()
    let settled = false
    const finish = (value?: T, error?: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (error !== undefined) reject(error)
      else resolve(value as T)
    }
    const abort = () => finish(undefined, new DOMException('已取消等待', 'AbortError'))
    const timer = setTimeout(
      () => finish(undefined, new DOMException(message, 'TimeoutError')),
      timeout,
    )
    signal?.addEventListener('abort', abort, { once: true })
    try {
      Promise.resolve(run()).then(
        (value) => (signal?.aborted ? abort() : finish(value)),
        (error) => finish(undefined, error),
      )
    } catch (error) {
      finish(undefined, error)
    }
  })
}
export async function browserSubscription(signal?: AbortSignal): Promise<PushSubscription | null> {
  if (!('serviceWorker' in navigator)) return null
  const registration = await waitForPushStep(
    () => navigator.serviceWorker.getRegistration(scope),
    signal,
    15000,
    '核对浏览器订阅超时，请重试。',
  )
  signal?.throwIfAborted()
  if (!registration || new URL(registration.scope).pathname !== scope) return null
  const subscription = await waitForPushStep(
    () => registration.pushManager.getSubscription(),
    signal,
    15000,
    '核对浏览器订阅超时，请重试。',
  )
  signal?.throwIfAborted()
  return subscription
}
async function active(
  registration: ServiceWorkerRegistration,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted()
  if (registration.active) return
  const worker = registration.installing || registration.waiting
  if (!worker) throw Error('浏览器推送准备失败，请刷新后重试。')
  let cleanup = () => {}
  try {
    await waitForPushStep(
      () =>
        new Promise<void>((resolve, reject) => {
          const change = () => {
            if (worker.state === 'activated') resolve()
            else if (worker.state === 'redundant') reject(Error('浏览器推送脚本未能启用，请重试。'))
          }
          cleanup = () => worker.removeEventListener('statechange', change)
          worker.addEventListener('statechange', change)
          change()
        }),
      signal,
      15000,
      '浏览器推送准备超时，请重试。',
    )
    signal?.throwIfAborted()
  } finally {
    cleanup()
  }
}
/** Invoke directly from the click handler to preserve the browser's permission gesture. */
export async function subscribeBrowser(
  label: string,
  renew = false,
  options: { signal?: AbortSignal; onStage?: (stage: string) => void } = {},
): Promise<PushDevice> {
  const { signal, onStage } = options
  signal?.throwIfAborted()
  const issue = browserPushIssue()
  if (issue) throw Error(issue)
  const step = async <T>(
    stage: string,
    run: () => PromiseLike<T>,
    timeout = 15000,
    message = '浏览器推送操作超时，请刷新状态后重试。',
  ): Promise<T> => {
    signal?.throwIfAborted()
    onStage?.(stage)
    const result = await waitForPushStep(run, signal, timeout, message)
    signal?.throwIfAborted()
    return result
  }
  // step invokes run synchronously, before its first await; the permission prompt keeps the click gesture.
  const permission =
    Notification.permission === 'granted'
      ? 'granted'
      : await step(
          '请在浏览器提示中允许通知…',
          () => Notification.requestPermission(),
          20000,
          '等待通知授权超时，可以取消浏览器提示后重试。',
        )
  signal?.throwIfAborted()
  if (permission !== 'granted')
    throw Error(
      permission === 'denied'
        ? '通知权限已被拒绝，请在网站权限设置中调整。'
        : '尚未允许通知，可以稍后重试。',
    )
  const { public_key } = await step('正在准备推送设置…', () =>
    request<{ public_key: string }>('webpush-command', { operation: 'initialize' }, signal),
  )
  const registration = await step('正在准备浏览器推送…', () =>
    navigator.serviceWorker.register('/huohuo/webpush/sw.js', { scope, updateViaCache: 'none' }),
  )
  await active(registration, signal)
  signal?.throwIfAborted()
  let subscription = await step('正在核对浏览器订阅…', () =>
    registration.pushManager.getSubscription(),
  )
  const key = keyBytes(public_key)
  if (subscription && renew) {
    const existing = subscription
    await step('正在更新失效订阅…', () => existing.unsubscribe())
    subscription = null
  }
  if (subscription && subscription.options.applicationServerKey) {
    const old = new Uint8Array(subscription.options.applicationServerKey)
    if (old.length !== key.length || old.some((value, index) => value !== key[index])) {
      const existing = subscription
      await step('正在更新浏览器订阅…', () => existing.unsubscribe())
      subscription = null
    }
  }
  subscription ??= await step(
    '正在连接浏览器推送服务…',
    () => registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }),
    30000,
    '连接浏览器推送服务超时，请刷新状态后重试；稍后生成的本地订阅不会自动保存到火火。',
  )
  signal?.throwIfAborted()
  const selected = subscription
  return step(
    '正在保存设备订阅…',
    () =>
      request<PushDevice>(
        'webpush-command',
        {
          operation: 'subscribe',
          label: label.trim() || '我的浏览器',
          subscription: selected.toJSON(),
        },
        signal,
      ).catch((error) => {
        if (error instanceof Error && error.message.includes('不支持该推送服务地址'))
          throw new UnsupportedPushServiceError(selected.endpoint)
        throw error
      }),
    15000,
    '保存结果待核对，请刷新设备状态，不要重复提交。',
  )
}
