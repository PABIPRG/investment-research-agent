import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import { relative, sep } from 'node:path'
import type { InstallHooks, InstallPlan } from './install.js'

const gb = (bytes: number | null) => bytes === null ? '未知' : `${(bytes / 1e9).toFixed(2)} GB`
const mb = (bytes: number) => bytes < 100_000 ? `${(bytes / 1e3).toFixed(1)} KB` : `${(bytes / 1e6).toFixed(1)} MB`
const memory = (bytes: number | null) => {
  if (bytes === null) return '未知'
  return bytes < 2 ** 30 ? `${Math.floor(bytes / 2 ** 20)} MiB` : `${Number((bytes / 2 ** 30).toFixed(2))} GiB`
}
function displayPath(path: string) {
  const local = relative(homedir(), path)
  if (!local) return '~'
  return local === '..' || local.startsWith(`..${sep}`) ? path : `~${sep}${local}`
}

export function installUI(assumeYes: boolean): Pick<InstallHooks, 'confirm' | 'downloadProgress'> {
  const interactive = process.stdin.isTTY && process.stderr.isTTY
  const output = process.stderr
  let lastUpdate = 0
  let lineActive = false
  const clear = () => {
    if (lineActive) { output.write('\r\x1b[2K'); lineActive = false }
  }
  const line = (text: string) => { clear(); output.write(text + '\n') }
  const heading = (text: string) => line(interactive && process.env.TERM !== 'dumb' && process.env.NO_COLOR === undefined
    ? `\x1b[1m${text}\x1b[22m` : text)

  return {
    async confirm(plan: InstallPlan) {
      const { sample, policy, disks } = plan.resources
      const narrow = interactive && output.columns > 0 && output.columns < 48
      line('')
      heading('火火安装 · 确认计划')
      line(`  安装到  ${displayPath(plan.home)}`)
      line('')
      heading('本机资源')
      for (const [index, disk] of disks.entries()) {
        const location = sample.disks.find(item => item.device === disk.device)?.paths[0] ?? plan.home
        if (disks.length > 1) line(`  磁盘 ${index + 1}  ${displayPath(location)}`)
        const need = `建议预留 ${gb(disk.requiredBytes)}`
        const free = `可用 ${gb(disk.availableBytes)}`
        line(narrow ? `  磁盘  ${need}\n        ${free}` : `  磁盘  ${need} · ${free}`)
      }
      const available = `可用 ${memory(sample.availableMemoryBytes)}`
      line(`  内存  ${available}`)
      line(`        安装建议预留 ${memory(policy.startupHeadroomBytes)}`)
      if (policy.observedInstallRssBytes) line(`        历史安装峰值约 ${memory(policy.observedInstallRssBytes)}`)
      for (const reason of plan.resources.reasons) line(`  提示  ${reason}`)
      if (plan.resources.reasons.length) line('  可以继续安装；是否成功以实际安装结果为准。')

      line('')
      heading('下载计划')
      const bytes = plan.downloads.reduce((total, file) => total + file.size, 0)
      line(plan.downloads.length ? `  固定资源待下载  ${plan.downloads.length} 项 · ${mb(bytes)}` : '  固定资源无需联网下载')
      const local = [plan.bundled ? `随包 ${plan.bundled} 项` : '', plan.cached ? `复用缓存 ${plan.cached} 项` : ''].filter(Boolean)
      if (local.length) line(`  ${local.join(' · ')}`)
      for (const file of plan.downloads) {
        line(`  ${file.name}  ${mb(file.size)}`)
        line(`    来源  ${file.host}`)
      }
      if (plan.downloads.length || plan.bundled) line(`  保存到  ${displayPath(plan.home)}/cache`)
      if (plan.upstreamWheelCount !== undefined) line(`  Python 上游文件  ${plan.upstreamWheelCount} 项`)
      line('  npm 和 Python 依赖仍可能联网')
      line('')
      if (assumeYes) return true
      if (!interactive) throw new Error('需要确认安装。请在终端运行，或在火火命令末尾加上 --yes。')
      const terminal = createInterface({ input: process.stdin, output, terminal: true })
      try {
        const answers = terminal[Symbol.asyncIterator]()
        output.write('继续安装？[y/N] ')
        const answer = await answers.next()
        return !answer.done && /^(y|yes|是)$/i.test(answer.value.trim())
      } finally { terminal.close() }
    },
    downloadProgress(file, event) {
      const label = `[${file.index}/${file.total}] ${file.name}`
      if (event.status === 'probing') {
        line(`${label}  正在检查下载源是否可达`)
      } else if (event.status === 'start') {
        lastUpdate = Date.now()
        line(`${label}  ${event.host ? `正在连接 ${event.host}` : '正在读取随包资源'}  ${mb(file.size)}`)
      } else if (event.status === 'cached') {
        line(`${label}  已校验并复用缓存`)
      } else if (event.status === 'verified') {
        line(`${label}  已完成并校验  ${mb(file.size)}`)
      } else if (event.status === 'retry') {
        line(`${label}  ${event.host} 下载未完成，准备重试`)
      } else if (event.status === 'failed') {
        clear()
      } else {
        const now = Date.now()
        if (now - lastUpdate < (interactive ? 180 : 15_000)) return
        lastUpdate = now
        const percent = Math.min(99, Math.floor(100 * event.bytes / file.size))
        const filled = Math.floor(percent / 10)
        const value = `[${'#'.repeat(filled)}${'-'.repeat(10 - filled)}] ${percent}%  ${mb(event.bytes)} / ${mb(file.size)}`
        if (interactive && (output.columns ?? 0) >= value.length) {
          clear()
          output.write(value)
          lineActive = true
        } else line(`${label}  ${value}`)
      }
    },
  }
}
