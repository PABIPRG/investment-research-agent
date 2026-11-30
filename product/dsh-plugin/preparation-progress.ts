/** Public preparation facts only: never forward raw subprocess output or URLs. */
export type PreparationActivity = 'checking' | 'resolving' | 'downloading' | 'installing' | 'retrying'
export type PreparationDetail = {
  startedAt: number; lastActivityAt: number; activity: PreparationActivity
  package?: string; fileBytes?: number; fileTotalBytes?: number; bytesPerSecond?: number
  failure?: 'network' | 'integrity' | 'missing-distribution' | 'compatibility' | 'space'
}
const normalized = (name: string) => name.toLowerCase().replaceAll('_', '-').replaceAll('.', '-')
export class PreparationTracker {
  detail: PreparationDetail
  private pending = { stdout: '', stderr: '' }
  private allowed: Set<string>
  private sample?: { bytes: number; time: number }
  constructor(lock: string, now = Date.now()) {
    this.allowed = new Set([...lock.matchAll(/^([\w.-]+)==/gm)].map(match => normalized(match[1])))
    this.detail = { startedAt: now, lastActivityAt: now, activity: 'checking' }
  }
  begin(now = Date.now()) {
    this.pending = { stdout: '', stderr: '' }; this.sample = undefined
    this.detail = { startedAt: this.detail.startedAt, lastActivityAt: now, activity: 'checking' }
  }
  feed(text: string, stream: 'stdout' | 'stderr', now = Date.now()) {
    this.detail.lastActivityAt = now
    const lines = (this.pending[stream] + text).split(/[\r\n]/)
    this.pending[stream] = lines.pop()!.slice(-2048)
    for (const raw of lines) this.line(raw.slice(0, 2048).replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''), now)
  }
  finish(now = Date.now()) {
    for (const stream of ['stdout', 'stderr'] as const) {
      if (this.pending[stream]) this.feed('\n', stream, now)
    }
  }
  private line(line: string, now: number) {
    const collected = /^Collecting ([\w.-]+)(?:[=<>!~\s]|$)/.exec(line)
    if (collected && this.allowed.has(normalized(collected[1]))) {
      this.detail = { startedAt: this.detail.startedAt, lastActivityAt: now, activity: 'resolving', package: normalized(collected[1]) }
      this.sample = undefined
    }
    if (/^\s*(Downloading|Using cached) /.test(line)) {
      this.detail.activity = 'downloading'; this.detail.fileBytes = undefined; this.detail.fileTotalBytes = undefined; this.detail.bytesPerSecond = undefined; this.sample = undefined
    }
    const progress = /^Progress (\d+) of (\d+)\s*$/.exec(line)
    if (progress) {
      const bytes = Number(progress[1]), total = Number(progress[2])
      if (Number.isSafeInteger(bytes) && Number.isSafeInteger(total) && bytes >= 0 && total >= bytes && total <= 20 * 1024 ** 3) {
        this.detail.activity = 'downloading'; this.detail.fileBytes = bytes; this.detail.fileTotalBytes = total || undefined
        if (this.sample && now > this.sample.time && bytes >= this.sample.bytes) this.detail.bytesPerSecond = Math.round((bytes - this.sample.bytes) * 1000 / (now - this.sample.time))
        this.sample = { bytes, time: now }
      }
    }
    if (/Retrying \(|WARNING:.*(?:Retry|timed out)/i.test(line)) { this.detail.activity = 'retrying'; this.detail.fileBytes = this.detail.fileTotalBytes = this.detail.bytesPerSecond = undefined; this.sample = undefined }
    if (/Installing collected packages|Building wheel|Preparing metadata/.test(line)) { this.detail.activity = 'installing'; this.detail.fileBytes = this.detail.fileTotalBytes = this.detail.bytesPerSecond = undefined }
    if (/ERROR:|Could not fetch URL|^\S*(?:TimeoutError|ConnectionError|SSLError|NetworkConnectionError):/i.test(line)) {
      if (this.detail.failure === 'integrity' || this.detail.failure === 'space') return
      if (/HASHES|hash mismatch/i.test(line)) this.detail.failure = 'integrity'
      else if (/No space left|disk full/i.test(line)) this.detail.failure = 'space'
      else if (/not a supported wheel|requires a different Python/i.test(line)) this.detail.failure = 'compatibility'
      else if (/No matching distribution|Could not find a version that satisfies/i.test(line)) this.detail.failure ??= 'missing-distribution'
      else if (/connection|timed? ?out|SSL|certificate|network|resolve|Could not fetch URL/i.test(line)) this.detail.failure = 'network'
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
  return ({ network: '依赖下载连接失败。请检查网络后重试；已下载缓存和业务数据保留。', integrity: '下载内容未通过摘要校验，已停止安装。请重试；持续失败时需检查安装包与下载来源。', 'missing-distribution': '下载源没有提供当前 Python 或平台所需的锁定依赖。请保留日志并检查此候选支持的平台。', compatibility: '当前 Python 或平台没有匹配的依赖包。请保留日志并检查此候选支持的平台。', space: '磁盘空间不足，准备已停止。请释放空间后重试，业务数据保留。' } as const)[detail?.failure as NonNullable<PreparationDetail['failure']>] ?? '业务环境准备未完成。请重试；详细原因已保存到本地准备日志，业务数据保留。'
}
export function preparationView(detail?: PreparationDetail, now = Date.now()) {
  if (!detail) return { activity: '', elapsed: '', notice: '首次准备需要下载运行组件，完成后进入工作空间。' }
  const seconds = Math.max(0, Math.floor((now - detail.startedAt) / 1000)), quiet = Math.max(0, Math.floor((now - detail.lastActivityAt) / 1000))
  const activity = ({ checking: '正在检查环境', resolving: '正在处理依赖', downloading: '正在下载', installing: '正在安装或校验', retrying: '连接不稳定，正在重试' })[detail.activity]
  const size = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`
  const transfer = detail.activity === 'downloading' && detail.fileTotalBytes ? `当前文件 ${size(detail.fileBytes ?? 0)} / ${size(detail.fileTotalBytes)}${detail.bytesPerSecond && quiet < 5 ? ` · ${size(detail.bytesPerSecond)}/秒` : ''}` : ''
  return { activity: activity + (detail.package ? `：${detail.package}` : ''), elapsed: `已准备 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`, transfer,
    notice: quiet >= 45 ? '暂未收到新的安装输出，下载或安装仍可能在继续。可以继续等待，也可取消后重试。' : detail.activity === 'retrying' ? '正在等待下载源响应；请检查网络连接。' : '首次准备需要下载运行组件，完成后进入工作空间。' }
}
