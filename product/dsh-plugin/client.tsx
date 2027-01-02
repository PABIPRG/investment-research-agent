import { useSyncExternalStore } from 'react'
import type { DshUiContext } from '../ui/dsh-face.js'
import { apply as installProductUi, inject as productInject } from '../ui/client.js'
import { setProductConnection } from '../ui/transport.js'
import controls from '../ui/shared/Controls.module.css'
import styles from './Preparation.module.css'
import type { State } from './runtime.js'
import { preparationMetrics, preparationView } from './preparation-progress.js'
declare const __HUOHUO_PLUGIN_CSS__: string
async function status(action?: 'retry' | 'cancel', signal?: AbortSignal): Promise<State & { scope?: string }> {
  const response = await fetch('api/huohuo-dsh/connection', { redirect: 'error', cache: 'no-store', signal,
    ...(action ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) } : {}) })
  if (!response.ok) throw Error('操作未完成，请刷新运行状态后重试。')
  return response.json()
}
type Operation = 'refresh' | 'retry' | 'cancel'
type PanelState = { state: State; busy?: Operation; failure?: string }

function Preparation({ state, busy, failure, check }: PanelState & { check: (name: Operation) => void }) {
  return (
    <section className={`${styles.panel} ${controls.controls}`}>
      <h2>火火运行状态</h2>
      <p role="status">{state.stage}</p>
      {state.version && <p>插件版本 {state.version}</p>}
      {(failure || state.error) && <p role="alert">{failure || state.error}</p>}
      <div className={styles.actions}>
        {state.retryable && (
          <button type="button" data-variant="primary" disabled={!!busy} onClick={() => void check('retry')}>
            {busy === 'retry' ? '正在重试…' : state.preparationMode === 'upgrade' ? '重试升级准备' : '重试准备'}
          </button>
        )}
        <button type="button" disabled={!!busy} onClick={() => void check('refresh')}>
          {busy === 'refresh' ? '正在刷新…' : '刷新状态'}
        </button>
      </div>
      <p>关闭浏览器后，运行中的 DSH 会继续处理任务。停止 DSH 或卸载插件后，业务数据保留。</p>
    </section>
  )
}
export const inject = productInject
export async function apply(ctx: DshUiContext) {
  ctx.effect(() => {
    const style = document.createElement('style'); style.textContent = __HUOHUO_PLUGIN_CSS__
    document.documentElement.dataset.huohuoUi = '1.4-r1'
    document.head.append(style); return () => { style.remove(); delete document.documentElement.dataset.huohuoUi }
  })
  const state = await status().catch(() => ({ status: 'failed', stage: '无法读取运行状态', error: '请检查 DSH 是否运行，然后刷新页面。' } as State & { scope?: string }))
  setProductConnection(state.scope ?? 'preparing')
  // Business views must not query an unprepared sidecar and show misleading errors.
  if (state.status === 'ready') installProductUi(ctx, { agentPreset: 'huohuo-dsh' })
  const dialog = document.createElement('dialog')
  dialog.className = `${styles.dialog} ${controls.controls}`
  dialog.setAttribute('aria-labelledby', 'huohuo-preparation-title')
  const title = document.createElement('h2'); title.id = 'huohuo-preparation-title'
  const message = document.createElement('p'); message.setAttribute('role', 'status')
  const error = document.createElement('p'); error.setAttribute('role', 'alert')
  const progress = document.createElement('progress'); progress.setAttribute('aria-label', '当前文件下载进度')
  const indeterminate = document.createElement('div')
  indeterminate.className = styles.indeterminate
  indeterminate.setAttribute('role', 'progressbar')
  indeterminate.setAttribute('aria-label', '当前准备步骤进行中')
  const progressTrack = document.createElement('div'); progressTrack.className = styles.progressTrack
  progressTrack.append(progress, indeterminate)
  const activity = document.createElement('p')
  const metrics = document.createElement('dl'); metrics.className = styles.metrics
  const metricValues = ['依赖包进度', '当前包', '包大小', '已下载', '下载速度'].map(label => {
    const term = document.createElement('dt'); term.textContent = label
    const value = document.createElement('dd')
    metrics.append(term, value)
    return value
  })
  const elapsed = document.createElement('p'); elapsed.className = styles.secondary
  const notice = document.createElement('p'); notice.className = styles.secondary
  const actions = document.createElement('div'); actions.className = styles.actions
  const retry = document.createElement('button'); retry.textContent = '重试准备'; retry.dataset.variant = 'primary'
  const cancel = document.createElement('button'); cancel.textContent = '取消准备'
  actions.append(retry, cancel); dialog.append(title, message, activity, progressTrack, metrics, elapsed, notice, error, actions)
  document.body.append(dialog)
  dialog.addEventListener('cancel', event => event.preventDefault())
  // 运行状态面板与启动弹窗共用一次轮询和操作状态，旧请求不能覆盖手动刷新。
  let active = true, needsReload = state.status !== 'ready'
  let panel: PanelState = { state }
  const listeners = new Set<() => void>()
  const publish = (next: PanelState) => {
    panel = next
    for (const listener of listeners) listener()
  }
  // Don't flash an installation dialog while the local probe and service start.
  // A long startup still gets the ordinary status and cancel controls.
  const quietUntil = Date.now() + 5000
  let preparationTimer: number | undefined
  let refreshRequest: AbortController | undefined
  const setText = (element: HTMLElement, text: string) => {
    if (element.textContent !== text) element.textContent = text
    if (element.hidden !== !text) element.hidden = !text
  }
  const renderPreparation = (next: State) => {
    window.clearTimeout(preparationTimer)
    const now = Date.now()
    const view = preparationView(next.preparation, now, next.dependenciesInstalled, next.dependencyCount, { mode: next.preparationMode, reused: next.dependenciesReused })
    const preparing = next.status === 'preparing'
    setText(activity, preparing || next.dependenciesInstalled ? view.activity || '正在初始化' : '')
    metrics.hidden = Boolean(next.dependenciesInstalled) || (!preparing && !(next.status === 'failed' && next.preparation)) || (next.dependencyCount === undefined && (!next.preparation || next.preparation.activity === 'checking'))
    setText(metrics.querySelector('dt')!, next.preparationMode === 'upgrade' ? '待补齐依赖' : '依赖包进度')
    const values = preparationMetrics(next.preparation, next.dependencyCount, now, next.status === 'failed')
    metricValues.forEach((element, index) => setText(element, values[index]))
    setText(elapsed, preparing ? view.elapsed : '')
    setText(notice, next.status === 'stopped' ? '已有环境、下载缓存和业务数据保留，可以重新准备。' : preparing ? view.notice : '')
    if (preparing && next.preparation) {
      // Refresh time-based text at the next elapsed-second boundary, even if a status request is still pending.
      const elapsedMs = Math.max(0, now - next.preparation.startedAt)
      preparationTimer = window.setTimeout(() => renderPreparation(next), 1000 - elapsedMs % 1000)
    }
  }
  const render = (next: State) => {
    if (!active) return
    if (next.status === 'ready') {
      window.clearTimeout(preparationTimer)
      dialog.close()
      if (needsReload) {
        needsReload = false
        window.location.reload()
      }
      return
    }
    needsReload = true
    if (next.status === 'preparing' && !dialog.open && Date.now() < quietUntil
        && (!next.preparationMode || next.preparationMode === 'startup')
        && next.dependencyCount === undefined && next.totalBytes === undefined) return
    // 已启动时，用户可以直接在当前设置页处理失败。离开后由原来的弹窗接管。
    if (state.status === 'ready' && listeners.size && !dialog.open) return
    const view = preparationView(next.preparation, Date.now(), next.dependenciesInstalled, next.dependencyCount, { mode: next.preparationMode, reused: next.dependenciesReused })
    setText(title, next.status === 'failed' ? next.preparationMode === 'upgrade' ? '火火升级准备未完成' : '火火暂时无法启动' : next.status === 'stopped' ? '准备已取消' : view.title)
    setText(retry, next.preparationMode === 'upgrade' ? '重试升级准备' : '重试准备')
    setText(message, next.stage)
    renderPreparation(next)
    setText(error, next.error ?? '')
    const total = next.dependenciesInstalled ? undefined : next.totalBytes ?? next.preparation?.fileTotalBytes
    const bytes = (next.totalBytes ? next.bytes : next.preparation?.fileBytes) ?? 0
    const preparing = next.status === 'preparing'
    progress.hidden = !preparing || !total
    const showIndeterminate = preparing && !total
    if (indeterminate.hidden === showIndeterminate) indeterminate.hidden = !showIndeterminate
    if (total) {
      if (progress.max !== total) progress.max = total
      if (!progress.hasAttribute('value') || progress.value !== bytes) progress.value = bytes
    }
    retry.hidden = !next.retryable; retry.disabled = !!panel.busy
    cancel.hidden = next.status !== 'preparing'; cancel.disabled = !!panel.busy
    if (!dialog.open) dialog.showModal()
  }
  const check = async (source: Operation | 'poll' | 'focus' = 'poll') => {
    if (!active || panel.busy || (refreshRequest && source === 'poll')) return
    if (source === 'retry' && !panel.state.retryable) return
    refreshRequest?.abort()
    const request = refreshRequest = new AbortController()
    if (source !== 'poll' && source !== 'focus') {
      retry.disabled = cancel.disabled = true
      publish({ state: panel.state, busy: source })
    }
    try {
      const action = source === 'retry' || source === 'cancel' ? source : undefined
      const next = await status(action, request.signal)
      if (!active || request.signal.aborted) return
      publish({ state: next })
      render(next)
    } catch {
      if (!active || request.signal.aborted) return
      const failure = source === 'retry' ? '重试未确认，请刷新状态后核对。'
        : source === 'cancel' ? '取消未确认，正在核对准备状态。'
        : '暂时无法读取最新进度，正在重新连接。'
      publish({ state: panel.state, failure })
      setText(error, failure)
    } finally {
      if (refreshRequest === request) {
        refreshRequest = undefined
        retry.disabled = cancel.disabled = false
      }
    }
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    void check('focus')
    return () => {
      listeners.delete(listener)
      if (!listeners.size && panel.state.status !== 'ready') render(panel.state)
    }
  }
  function RuntimeSettings() {
    const snapshot = useSyncExternalStore(subscribe, () => panel)
    return <Preparation {...snapshot} check={check} />
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'huohuo-runtime', order: 35, label: '火火运行状态' }, RuntimeSettings as any))
  const refreshVisible = () => { if (!document.hidden) void check('focus') }
  retry.onclick = () => { void check('retry') }; cancel.onclick = () => { void check('cancel') }
  render(state)
  const timer = window.setInterval(() => { if (!document.hidden) void check() }, 1500)
  window.addEventListener('focus', refreshVisible)
  document.addEventListener('visibilitychange', refreshVisible)
  ctx.effect(() => () => {
    active = false
    refreshRequest?.abort()
    clearInterval(timer)
    window.removeEventListener('focus', refreshVisible)
    document.removeEventListener('visibilitychange', refreshVisible)
    window.clearTimeout(preparationTimer)
    dialog.remove()
  })
}
