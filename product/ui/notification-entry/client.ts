import { authenticationToken, reminderDestination, reminderCopyUrl } from './target.js'
import './entry.css'

const status = document.querySelector<HTMLElement>('#status')!
const heading = document.querySelector<HTMLHeadingElement>('h1')!
const recovery = document.querySelector<HTMLElement>('#recovery')!
const form = document.querySelector<HTMLFormElement>('#auth')!
const input = document.querySelector<HTMLInputElement>('#credential')!
const submit = form.querySelector<HTMLButtonElement>('button')!
const retry = document.querySelector<HTMLButtonElement>('#retry')!
const guidance = document.querySelector<HTMLElement>('#guidance')!
const copy = document.querySelector<HTMLButtonElement>('#copy')!
const copyLabel = document.querySelector<HTMLLabelElement>('#copy-label')!
const copyStatus = document.querySelector<HTMLElement>('#copy-status')!
const manual = document.querySelector<HTMLElement>('#manual-copy')!
const reminderUrl = document.querySelector<HTMLTextAreaElement>('#reminder-url')!
const loginHelp = document.querySelector<HTMLDetailsElement>('#login-help')!
let busy = false

function destination(): string | null {
  return reminderDestination(location.hash)
}
function message(text: string) {
  status.textContent = text
}
function setBusy(value: boolean) {
  busy = value
  submit.disabled = retry.disabled = input.disabled = value
  form.setAttribute('aria-busy', String(value))
}
async function accessStatus(): Promise<number> {
  const response = await fetch('/api/huohuo/environment', {
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(15000),
  })
  if (response.status === 200) {
    // An HTML proxy error or login page must never be mistaken for product authentication.
    const data = await response.json()
    return typeof data.controlled === 'boolean' ? 200 : 502
  }
  return response.status
}
async function check() {
  if (busy) return
  form.hidden = guidance.hidden = loginHelp.hidden = recovery.hidden = true
  const target = destination()
  const activity = target === '/#huohuo-view=activity'
  const home = target === '/#huohuo-view=chat'
  heading.textContent = !target
    ? '无法打开这条提醒'
    : activity
      ? '查看动态'
      : home
        ? '打开火火'
        : '查看这次提醒'
  document.title = heading.textContent + ' · 火火'
  copyLabel.textContent = activity ? '动态入口' : home ? '火火入口' : '这次提醒的链接'
  copy.textContent = '复制' + copyLabel.textContent
  submit.textContent = activity ? '登录并查看动态' : home ? '登录并打开火火' : '登录并查看提醒'
  if (!target) {
    message('这条提醒链接不完整或已损坏。可以前往「动态」查找提醒，或返回火火首页。')
    recovery.hidden = false
    return
  }
  setBusy(true)
  message('正在确认访问状态…')
  try {
    const code = await accessStatus()
    if (code === 200) {
      location.replace(destination()!)
      return
    }
    if (code === 401) {
      message('当前浏览器尚未登录火火。请在平时使用火火的浏览器中打开。')
      loginHelp.hidden = false
      form.hidden = false
    } else if (code === 403) {
      message('当前地址不允许访问火火。请使用管理员提供的正式入口。')
    } else {
      message('暂时无法确认访问状态，请稍后重试。')
    }
  } catch {
    message('暂时无法连接火火，请检查网络后重试。')
  } finally {
    setBusy(false)
    guidance.hidden = false
  }
}
form.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (busy) return
  const token = authenticationToken(input.value, location.origin)
  input.value = ''
  if (!token) {
    message('请使用当前火火地址的完整认证链接，或有效的网页访问凭据。')
    input.focus()
    return
  }
  setBusy(true)
  message('正在认证…')
  try {
    // DSH alone exchanges the process token for its existing signed HttpOnly Cookie.
    // Fetch keeps the credential out of browser navigation history and the destination hash.
    const response = await fetch('/?token=' + encodeURIComponent(token), {
      credentials: 'same-origin',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    }).catch(() => null)
    // A successful DSH exchange returns 303. redirect:error stops before loading the index,
    // but the browser has already accepted its Set-Cookie. Confirm only via the guarded API.
    const code = await accessStatus()
    if (code === 200 && destination()) {
      location.replace(destination()!)
      return
    }
    message(
      response?.status === 401 || code === 401
        ? '认证未通过，凭据可能已失效。请使用火火本次启动提供的认证地址重试。'
        : '认证暂未完成，请检查网络或入口地址后重试。',
    )
  } catch {
    message('暂时无法连接火火，请检查网络后重试。')
  } finally {
    setBusy(false)
    if (!form.hidden) input.focus()
  }
})
copy.addEventListener('click', async () => {
  const url = reminderCopyUrl(location.origin, location.hash)
  if (!url) return
  try {
    await navigator.clipboard.writeText(url)
    manual.hidden = true
    copyStatus.textContent = '链接已复制，请到常用浏览器粘贴打开。'
  } catch {
    reminderUrl.value = url
    manual.hidden = false
    reminderUrl.focus()
    reminderUrl.select()
    copyStatus.textContent = '浏览器未允许自动复制，请手动复制下方链接。'
  }
})
reminderUrl.addEventListener('focus', () => reminderUrl.select())
retry.addEventListener('click', () => void check())
window.addEventListener('hashchange', () => {
  input.value = ''
  reminderUrl.value = ''
  manual.hidden = true
  copyStatus.textContent = ''
  loginHelp.open = false
  if (!busy) void check()
})
void check()
