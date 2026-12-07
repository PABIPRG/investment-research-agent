import { useEffect, useState } from 'react'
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
function Preparation() {
  const [state, setState] = useState<State>({ status: 'preparing', stage: '正在读取运行状态…' })
  useEffect(() => {
    let active = true
    const check = () => status().then(value => { if (active) setState(value) }).catch(() => { if (active) setState({ status: 'failed', stage: '无法读取运行状态', error: '请检查 DSH 是否运行，然后刷新页面。' }) })
    void check(); const timer = setInterval(check, 2000)
    return () => { active = false; clearInterval(timer) }
  }, [])
  return <section className={`${styles.panel} ${controls.controls}`}><h2>火火运行状态</h2><p role="status">{state.stage}</p>{state.version && <p>插件版本 {state.version}</p>}{state.error && <p role="alert">{state.error}</p>}<p>关闭浏览器后，运行中的 DSH 会继续处理任务。停止 DSH 或卸载插件后，业务数据保留。</p></section>
}
export const inject = productInject
export async function apply(ctx: DshUiContext) {
  ctx.effect(() => {
    const style = document.createElement('style'); style.textContent = __HUOHUO_PLUGIN_CSS__
    document.documentElement.dataset.huohuoUi = '1.4-r1'
    document.head.append(style); return () => { style.remove(); delete document.documentElement.dataset.huohuoUi }
  })
  ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'huohuo-runtime', order: 35, label: '火火运行状态' }, Preparation as any))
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
  let active = true, pending = false, needsReload = state.status !== 'ready'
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
    setText(metrics.querySelector('dt')!, next.preparationMode === 'upgrade' ? '待更新依赖' : '依赖包进度')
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
    retry.hidden = !next.retryable; retry.disabled = pending
    cancel.hidden = next.status !== 'preparing'; cancel.disabled = pending
    if (!dialog.open) dialog.showModal()
  }
  const action = async (name: 'retry' | 'cancel') => {
    refreshRequest?.abort()
    refreshRequest = undefined
    pending = true; retry.disabled = cancel.disabled = true
    try { render(await status(name)) } catch (failure) { error.hidden = false; error.textContent = String((failure as Error).message) }
    finally { pending = false; retry.disabled = cancel.disabled = false }
  }
  const refresh = async (replace = false) => {
    if (!active || pending || (refreshRequest && !replace)) return
    refreshRequest?.abort()
    const request = refreshRequest = new AbortController()
    try {
      const next = await status(undefined, request.signal)
      if (refreshRequest === request) render(next)
    } catch {
      if (active && !request.signal.aborted) setText(error, '暂时无法读取最新进度，正在重新连接。')
    } finally {
      if (refreshRequest === request) refreshRequest = undefined
    }
  }
  const refreshVisible = () => { if (!document.hidden) void refresh(true) }
  retry.onclick = () => { void action('retry') }; cancel.onclick = () => { void action('cancel') }
  render(state)
  const timer = window.setInterval(() => { if (!document.hidden) void refresh() }, 1500)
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
