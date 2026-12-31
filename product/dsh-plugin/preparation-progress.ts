/** Public preparation facts only: never forward raw subprocess output or URLs. */
export type PreparationActivity = 'checking' | 'resolving' | 'downloading' | 'installing' | 'retrying'
export type PreparationDetail = {
  startedAt: number; lastActivityAt: number; activity: PreparationActivity
  package?: string; fileBytes?: number; fileTotalBytes?: number; bytesPerSecond?: number; dependenciesPrepared?: number
  fileUpdatedAt?: number; fileComplete?: boolean; fileFromCache?: boolean
  failure?: 'incomplete-download' | 'network' | 'integrity' | 'incomplete-lock' | 'missing-distribution' | 'compatibility' | 'space'
}
const normalized = (name: string) => name.toLowerCase().replace(/[-_.]+/g, '-')
export class PreparationTracker {
  detail: PreparationDetail
  private pending = { stdout: '', stderr: '' }
  private allowed: Set<string>
  private sample?: { bytes: number; time: number }
  private dependencyPlan?: Set<string>
  private confirmed = new Set<string>()
  private prepared = new Set<string>()
  private tracking = false
  constructor(lock: string, now = Date.now()) {
    this.allowed = new Set([...lock.matchAll(/^([\w.-]+)==/gm)].map(match => normalized(match[1])))
    this.detail = { startedAt: now, lastActivityAt: now, activity: 'checking' }
  }
  begin(now = Date.now()) {
    const dependenciesPrepared = this.detail.dependenciesPrepared === undefined ? undefined : this.confirmed.size
    this.tracking = false
    this.prepared.clear()
    this.pending = { stdout: '', stderr: '' }; this.sample = undefined
    this.detail = { startedAt: this.detail.startedAt, lastActivityAt: now, activity: 'checking', dependenciesPrepared }
  }
  setDependencyPlan(names: string[]) {
    this.dependencyPlan = new Set(names.filter(name => this.allowed.has(name)))
  }
  commitDependencies() {
    for (const name of this.prepared) this.confirmed.add(name)
    this.prepared.clear()
  }
  trackTransfer(bytes: number, total: number, now: number, fromCache = false, complete = false) {
    if (!Number.isSafeInteger(bytes) || !Number.isSafeInteger(total) || bytes < 0 || total < 0
      || total > 20 * 1024 ** 3 || bytes > 20 * 1024 ** 3 || (total > 0 && bytes > total)) return
    const detail = this.detail
    if (detail.fileUpdatedAt === undefined || detail.fileBytes !== bytes) detail.fileUpdatedAt = now
    detail.activity = 'downloading'
    detail.fileBytes = bytes
    detail.fileComplete = complete && (!total || bytes === total)
    detail.fileTotalBytes = total || (detail.fileComplete ? bytes : undefined)
    detail.fileFromCache = fromCache
    if (!bytes || !this.sample || bytes < this.sample.bytes) {
      detail.bytesPerSecond = undefined
      this.sample = { bytes, time: now }
    } else if (bytes > this.sample.bytes && now > this.sample.time) {
      detail.bytesPerSecond = fromCache ? undefined : Math.round((bytes - this.sample.bytes) * 1000 / (now - this.sample.time))
      this.sample = { bytes, time: now }
    }
  }
  private beginFile() {
    this.detail.fileBytes = this.detail.fileTotalBytes = this.detail.bytesPerSecond = this.detail.fileUpdatedAt = undefined
    this.detail.fileComplete = this.detail.fileFromCache = undefined
    this.sample = undefined
  }
  feed(text: string, stream: 'stdout' | 'stderr', now = Date.now()) {
    this.detail.lastActivityAt = now
    const lines = (this.pending[stream] + text).split(/[\r\n]/)
    this.pending[stream] = lines.pop()!.slice(-2048)
    for (const raw of lines) this.line(raw.slice(0, 2048).replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''), now, stream)
  }
  finish(now = Date.now()) {
    for (const stream of ['stdout', 'stderr'] as const) {
      if (this.pending[stream]) this.feed('\n', stream, now)
    }
  }
  private line(line: string, now: number, stream: 'stdout' | 'stderr') {
    if (stream === 'stdout' && this.dependencyPlan) {
      if (line === 'Huohuo dependency tracking active') {
        this.tracking = true
        this.detail.dependenciesPrepared = this.confirmed.size + this.prepared.size
        return
      }
      const prepared = this.tracking && /^Huohuo dependency prepared ([\w.-]+)$/.exec(line)
      if (prepared) {
        const name = normalized(prepared[1])
        if (this.dependencyPlan.has(name) && !this.confirmed.has(name)) this.prepared.add(name)
        this.detail.dependenciesPrepared = this.confirmed.size + this.prepared.size
        return
      }
    }
    const collected = /^Collecting ([\w.-]+)(?:[=<>!~\s]|$)/.exec(line)
    if (collected && this.allowed.has(normalized(collected[1]))) {
      this.detail = { startedAt: this.detail.startedAt, lastActivityAt: now, activity: 'resolving',
        package: normalized(collected[1]), dependenciesPrepared: this.detail.dependenciesPrepared }
      this.beginFile()
    }
    if (/^\s*(Downloading|Using cached) /.test(line)) {
      this.beginFile()
      this.detail.activity = 'downloading'
      this.detail.fileFromCache = /^\s*Using cached /.test(line)
    }
    if (stream === 'stdout') {
      const transfer = /^Huohuo transfer (\d+) (\d+) (network|cache) (receiving|complete|incomplete)$/.exec(line)
      if (transfer) {
        if (transfer[1] === '0' && transfer[4] === 'receiving') this.beginFile()
        this.trackTransfer(Number(transfer[1]), Number(transfer[2]), now, transfer[3] === 'cache', transfer[4] === 'complete')
        if (transfer[4] === 'incomplete' && Number(transfer[2]) > Number(transfer[1]) &&
            !['integrity', 'incomplete-lock', 'space'].includes(this.detail.failure ?? '')) this.detail.failure = 'incomplete-download'
      } else {
        const progress = /^Progress (\d+) of (\d+)\s*$/.exec(line)
        if (progress) this.trackTransfer(Number(progress[1]), Number(progress[2]), now, false, progress[1] === progress[2])
      }
    }
    if (/Retrying \(|WARNING:.*(?:Retry|timed out)/i.test(line)) { this.detail.activity = 'retrying'; this.sample = undefined }
    if (/Installing collected packages|Building wheel|Preparing metadata/.test(line)) this.detail.activity = 'installing'
    if (/ERROR:|Could not fetch URL|^\S*(?:TimeoutError|ConnectionError|SSLError|NetworkConnectionError):/i.test(line)) {
      if (this.detail.failure === 'integrity' || this.detail.failure === 'incomplete-lock' || this.detail.failure === 'space') return
      if (/In --require-hashes mode, all requirements must have their versions pinned/i.test(line)) this.detail.failure = 'incomplete-lock'
      else if (/HASHES|hash mismatch/i.test(line)) this.detail.failure = 'integrity'
      else if (/No space left|disk full/i.test(line)) this.detail.failure = 'space'
      else if (/not a supported wheel|requires a different Python/i.test(line)) this.detail.failure = 'compatibility'
      else if (/No matching distribution|Could not find a version that satisfies/i.test(line)) this.detail.failure ??= 'missing-distribution'
      else if (/connection|timed? ?out|SSL|certificate|network|resolve|Could not fetch URL/i.test(line) && this.detail.failure !== 'incomplete-download') this.detail.failure = 'network'
    }
  }
}
export const preparationStepTimeoutMs = 10 * 60_000
export function pipLocalStepStalled(detail: PreparationDetail | undefined, now = Date.now()) {
  // pip's socket read timeout owns network stalls, including on older pip without raw progress.
  return detail && (detail.activity === 'checking' || detail.activity === 'installing')
    && now - detail.lastActivityAt >= preparationStepTimeoutMs
}
export function preparationFailure(detail: PreparationDetail | undefined, timeout = false) {
  if (timeout) return '本次准备步骤已超过 10 分钟，已停止。请检查网络后重试；已下载的缓存和业务数据保留。'
  return ({ 'incomplete-download': '依赖下载中断，未收到完整文件。自动重试未成功，请重试准备；已下载缓存和业务数据保留。', network: '依赖下载连接失败。请检查网络后重试；已下载缓存和业务数据保留。', integrity: '下载内容未通过摘要校验，已停止安装。请重试；持续失败时需检查安装包与下载来源。', 'incomplete-lock': '业务依赖锁缺少完整版本或摘要，已停止安装。请更新火火插件后重试。', 'missing-distribution': '下载源没有提供当前 Python 或平台所需的锁定依赖。请保留日志并检查此候选支持的平台。', compatibility: '当前 Python 或平台没有匹配的依赖包。请保留日志并检查此候选支持的平台。', space: '磁盘空间不足，准备已停止。请释放空间后重试，业务数据保留。' } as const)[detail?.failure as NonNullable<PreparationDetail['failure']>] ?? '业务环境准备未完成。请重试；详细原因已保存到本地准备日志，业务数据保留。'
}
export type PreparationMode = 'install' | 'upgrade' | 'startup' | 'repair'
const preparationCopy = {
  install: ['首次安装火火', '首次安装需要准备运行组件，完成后进入工作空间。'],
  upgrade: ['正在补齐新版火火的依赖', '正在准备新版本，已有业务数据保留。'],
  repair: ['正在修复火火运行环境', '正在补齐本地运行组件，已有业务数据保留。'],
  startup: ['正在启动火火', '正在检查已有环境，完成后进入工作空间。'],
} as const
export function preparationView(detail?: PreparationDetail, now = Date.now(), dependenciesInstalled = false, total?: number, context: { mode?: PreparationMode; reused?: number } = {}) {
  const [title, hint] = context.mode ? preparationCopy[context.mode] : ['正在准备火火', '正在检查运行状态。']
  const notice = context.reused && context.mode === 'upgrade'
    ? `已复用 ${context.reused} 个依赖` + (total ? `，需准备 ${total} 个。优先使用本地缓存。` : '。')
    : hint
  const complete = dependenciesInstalled
    ? context.mode === 'startup' ? '已有依赖检查完成'
      : context.mode === 'upgrade' ? `本次依赖已准备完成${total === undefined ? '' : `（${total}/${total}）`}`
        : `依赖已安装完成${total === undefined ? '' : `（${total}/${total}）`}` : ''
  const completeNotice = context.mode === 'upgrade' && context.reused ? `已复用 ${context.reused} 个依赖。` : ''
  if (!detail) return { title, activity: complete, elapsed: '', notice: complete ? completeNotice : notice }
  const seconds = Math.max(0, Math.floor((now - detail.startedAt) / 1000)), quiet = Math.max(0, Math.floor((now - detail.lastActivityAt) / 1000))
  const activity = detail.activity === 'downloading' && detail.fileFromCache ? '正在读取下载缓存'
    : ({ checking: '正在检查环境', resolving: '正在处理依赖', downloading: '正在下载', installing: '正在安装或校验', retrying: '连接不稳定，正在重试' })[detail.activity]
  return { title, activity: complete || activity, elapsed: `已准备 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`,
    notice: complete ? completeNotice : quiet >= 45 ? '暂未收到新的安装输出，下载或安装仍可能在继续。可以继续等待，也可取消后重试。' : detail.activity === 'retrying' ? '正在等待下载源响应；请检查网络连接。' : notice }
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

export function preparationMetrics(detail: PreparationDetail | undefined, total: number | undefined, now = Date.now(), stopped = false) {
  const count = total === undefined ? '待统计' : `${detail?.dependenciesPrepared ?? (total === 0 ? 0 : '—')} / ${total}`
  const size = detail?.fileTotalBytes
  const downloaded = detail?.fileBytes
  const percent = size && downloaded !== undefined ? `（${Math.floor(downloaded * 100 / size)}%）` : ''
  let speed = '暂无传输'
  if (stopped) speed = '已停止'
  else if (detail?.activity === 'retrying') speed = '等待重连'
  else if (detail?.fileFromCache) speed = '使用缓存'
  else if (detail?.fileComplete) speed = '已下载'
  else if (detail?.activity === 'downloading') {
    speed = detail.bytesPerSecond !== undefined && now - (detail.fileUpdatedAt ?? 0) < 5000
      ? `${formatBytes(detail.bytesPerSecond)}/秒` : '等待下载数据'
  }
  return [count, detail?.package ?? '—', size === undefined ? '—' : formatBytes(size),
    downloaded === undefined ? '—' : formatBytes(downloaded) + percent, speed]
}
