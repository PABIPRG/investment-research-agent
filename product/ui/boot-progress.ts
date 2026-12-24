/** Runs from the index HTML before React; observe DSH's public resource graph without changing its loader. */
export function installBootProgress(): void {
  const root = document.getElementById('huohuo-boot')
  if (!root) return
  const stage = root.querySelector<HTMLElement>('[data-boot-stage]')!
  const detail = root.querySelector<HTMLElement>('[data-boot-detail]')!
  const progress = root.querySelector<HTMLProgressElement>('progress')!
  const retry = root.querySelector<HTMLButtonElement>('button')!
  const hint = root.querySelector<HTMLElement>('[data-boot-hint]')!
  const resources = new Map<string, string>()
  const completed = new Set<string>(),
    failed = new Set<string>()
  let stopped = false,
    slow = false
  const localUrl = (value: string) => {
    try {
      const url = new URL(value, document.baseURI)
      return url.origin === location.origin ? url.href : undefined
    } catch {
      return undefined
    }
  }
  const add = (value: string, name: string) => {
    const url = localUrl(value)
    if (url) resources.set(url, name)
  }
  const discover = () => {
    const wire = (
      globalThis as typeof globalThis & {
        __DSH_BOOT__?: { batches?: { url: string; entries?: string[] }[] }
      }
    ).__DSH_BOOT__
    for (const batch of wire?.batches ?? []) {
      if (typeof batch.url !== 'string') continue
      const ids = batch.entries ?? []
      const name = ids.some((id) => /huohuo|@huohuo\//.test(id))
        ? '火火界面与功能'
        : ids.some((id) => /conversation|editor|composer/.test(id))
          ? '对话与编辑器组件'
          : '基础运行组件'
      add(batch.url, name)
    }
    for (const el of document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>(
      'script[src],link[rel="modulepreload"],link[rel="stylesheet"]',
    )) {
      add(
        el instanceof HTMLScriptElement ? el.src : el.href,
        el instanceof HTMLScriptElement
          ? '网页启动程序'
          : el.rel === 'stylesheet'
            ? '界面样式'
            : '网页基础组件',
      )
    }
  }
  const record = (entry: PerformanceEntry) => {
    const resource = entry as PerformanceResourceTiming
    const url = localUrl(entry.name)
    // HTTP errors and zero-byte failures are not successful downloads. Cached bodies still have decoded size.
    if (
      url &&
      resources.has(url) &&
      !failed.has(url) &&
      resource.decodedBodySize > 0 &&
      !(resource.responseStatus >= 400)
    )
      completed.add(url)
  }
  const render = () => {
    const count = [...resources.keys()].filter((url) => completed.has(url)).length
    if (resources.size) {
      progress.max = resources.size
      progress.value = count
      progress.setAttribute('aria-valuetext', `已完成 ${count} / ${resources.size} 个资源包`)
      detail.textContent = `已完成 ${count} / ${resources.size} 个资源包`
      const pending = [
        ...new Set([...resources].filter(([url]) => !completed.has(url)).map(([, name]) => name)),
      ]
      stage.textContent = pending.length
        ? `正在加载${pending.slice(0, 2).join('、')}`
        : '正在启动火火界面'
    }
    if (failed.size) {
      stage.textContent = '部分界面资源加载失败'
      hint.textContent = '请检查网络后重新加载，已有对话和研究记录会保留。'
      retry.hidden = false
    } else if (slow) {
      hint.textContent = '首次打开可能需要更久。若长时间没有变化，可以重新加载。'
      retry.hidden = false
    }
  }
  const finish = () => {
    stopped = true
    observer.disconnect()
    timing?.disconnect()
    clearInterval(poll)
    clearTimeout(slowTimer)
    document.removeEventListener('load', loaded, true)
    document.removeEventListener('error', errored, true)
    root.remove()
  }
  const check = () => {
    if (stopped) return
    const navigation = document.querySelector('[data-huohuo-navigation]')
    const entry = document.querySelector<HTMLElement>('[data-huohuo-entry]')?.dataset.huohuoEntry
    const panel = document.documentElement.dataset.huohuoPanel
    if (navigation && ((panel && panel !== 'chat') || entry === 'ready' || entry === 'error')) {
      finish()
      return
    }
    const boot = document.querySelector('[data-dsh-boot]')
    if (boot && !boot.querySelector('[data-dsh-boot-spinner]')) {
      stage.textContent = '界面启动遇到问题'
      hint.textContent = '请重新加载页面。已有对话和研究记录会保留。'
      retry.hidden = false
      return
    }
    discover()
    for (const entry of performance.getEntriesByType('resource')) record(entry)
    render()
  }
  const loaded = (event: Event) => {
    const target = event.target
    if (target instanceof HTMLScriptElement || target instanceof HTMLLinkElement) {
      const url = localUrl(target instanceof HTMLScriptElement ? target.src : target.href)
      if (url) completed.add(url)
      check()
    }
  }
  const errored = (event: Event) => {
    const target = event.target
    if (target instanceof HTMLScriptElement || target instanceof HTMLLinkElement) {
      const url = localUrl(target instanceof HTMLScriptElement ? target.src : target.href)
      if (url && resources.has(url)) {
        failed.add(url)
        completed.delete(url)
        render()
      }
    }
  }
  retry.addEventListener('click', () => location.reload())
  document.addEventListener('load', loaded, true)
  document.addEventListener('error', errored, true)
  const observer = new MutationObserver((records) => {
    if (records.some((record) => !root.contains(record.target))) check()
  })
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-huohuo-entry', 'data-huohuo-panel'],
  })
  let timing: PerformanceObserver | undefined
  try {
    timing = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) record(entry)
      check()
    })
    timing.observe({ type: 'resource', buffered: true })
  } catch {
    /* Older browsers still receive script load events and stage feedback. */
  }
  const poll = setInterval(check, 500)
  const slowTimer = setTimeout(() => {
    slow = true
    check()
  }, 15000)
  check()
}
