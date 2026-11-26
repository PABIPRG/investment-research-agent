import { useEffect, useState } from 'react'
import type { DshUiContext } from '../ui/dsh-face.js'
import { apply as installProductUi, inject as productInject } from '../ui/client.js'
import { setProductConnection } from '../ui/transport.js'
import controls from '../ui/shared/Controls.module.css'
import styles from './Preparation.module.css'
import type { State } from './runtime.js'
declare const __HUOHUO_PLUGIN_CSS__: string
async function status(action?: 'retry' | 'cancel'): Promise<State & { scope?: string }> {
  const response = await fetch('api/huohuo-dsh/connection', { redirect: 'error', cache: 'no-store',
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
    document.head.append(style); return () => style.remove()
  })
  ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'huohuo-runtime', order: 35, label: '火火运行状态' }, Preparation as any))
  const state = await status().catch(() => ({ status: 'failed', stage: '无法读取运行状态', error: '请检查 DSH 是否运行，然后刷新页面。' } as State & { scope?: string }))
  setProductConnection(state.scope ?? 'preparing')
  installProductUi(ctx, { agentPreset: 'huohuo-dsh' })
  const dialog = document.createElement('dialog')
  dialog.className = `${styles.dialog} ${controls.controls}`
  dialog.setAttribute('aria-labelledby', 'huohuo-preparation-title')
  const title = document.createElement('h2'); title.id = 'huohuo-preparation-title'
  const message = document.createElement('p'); message.setAttribute('role', 'status')
  const error = document.createElement('p'); error.setAttribute('role', 'alert')
  const progress = document.createElement('progress'); progress.setAttribute('aria-label', '环境准备进度')
  const actions = document.createElement('div'); actions.className = styles.actions
  const retry = document.createElement('button'); retry.textContent = '重试准备'; retry.dataset.variant = 'primary'
  const cancel = document.createElement('button'); cancel.textContent = '取消准备'
  actions.append(retry, cancel); dialog.append(title, message, progress, error, actions)
  document.body.append(dialog)
  dialog.addEventListener('cancel', event => event.preventDefault())
  let active = true, pending = false, needsReload = state.status !== 'ready'
  const render = (next: State) => {
    if (!active) return
    if (next.status === 'ready') { dialog.close(); if (needsReload) window.location.reload(); return }
    needsReload = true
    title.textContent = next.status === 'failed' ? '火火暂时无法启动' : next.status === 'stopped' ? '准备已取消' : '正在准备火火'
    message.textContent = next.stage
    error.textContent = next.error ?? ''; error.hidden = !next.error
    progress.hidden = next.status !== 'preparing'
    if (next.totalBytes) { progress.max = next.totalBytes; progress.value = next.bytes ?? 0; message.textContent += `（${Math.round((next.bytes ?? 0) / next.totalBytes * 100)}%）` }
    else progress.removeAttribute('value')
    retry.hidden = !next.retryable; retry.disabled = pending
    cancel.hidden = next.status !== 'preparing'; cancel.disabled = pending
    if (!dialog.open) dialog.showModal()
  }
  const action = async (name: 'retry' | 'cancel') => {
    pending = true; retry.disabled = cancel.disabled = true
    try { render(await status(name)) } catch (failure) { error.hidden = false; error.textContent = String((failure as Error).message) }
    finally { pending = false; retry.disabled = cancel.disabled = false }
  }
  retry.onclick = () => { void action('retry') }; cancel.onclick = () => { void action('cancel') }
  render(state)
  const timer = setInterval(() => { if (!pending) void status().then(render).catch(() => { if (active) render({ status: 'failed', stage: '无法读取运行状态', error: '请检查 DSH 是否运行，然后刷新页面。' }) }) }, 1500)
  ctx.effect(() => () => { active = false; clearInterval(timer); dialog.remove() })
}
