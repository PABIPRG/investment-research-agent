import { setTimeout as delay } from 'node:timers/promises'
import { readInstallation } from './install.js'
import { readResidentMode } from './resident-mode.js'
import { control } from './control.js'

async function statusLines(home: string): Promise<string[]> {
  const title = '火火 · 运行状态'
  const installed = await readInstallation(home)
  if (!installed) return [title, '尚未安装火火。']
  if (installed.status !== 'ready') return [title, '安装尚未完成。']
  const running = await control(home, installed.releaseDigest, 'status')
  const lines = [title, running ? '服务正在运行。' : '服务未启动。']
  const mode = await readResidentMode(home)
  if (mode) lines.push(mode.mode === 'server' ? '服务器模式：再次运行 server 获取新的 DSH 配对链接。' : '本机模式：再次运行 local 打开火火。')
  return lines
}

export async function showStatus(home: string, watch: boolean): Promise<void> {
  const output = process.stdout
  if (!watch || !output.isTTY || process.env.TERM === 'dumb') {
    output.write((await statusLines(home)).join('\n') + '\n')
    return
  }
  const stop = new AbortController()
  const close = () => stop.abort()
  const input = process.stdin
  const raw = input.isTTY
  const wasRaw = input.isRaw
  const onKey = (chunk: Buffer) => { if (chunk.includes(3)) close() }
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
  try {
    if (raw) {
      input.setRawMode(true)
      input.on('data', onKey)
      input.resume()
    }
    output.write('\x1b[?1049h\x1b[?25l')
    while (!stop.signal.aborted) {
      const lines = await statusLines(home)
      if (stop.signal.aborted) break
      output.write('\x1b[H\x1b[0J' + [...lines, '', '每 2 秒刷新 · Ctrl+C 关闭看板'].join('\n'))
      await delay(2000, undefined, { signal: stop.signal }).catch(error => {
        if (!stop.signal.aborted) throw error
      })
    }
  } finally {
    output.write('\x1b[?25h\x1b[?1049l')
    if (raw) {
      input.off('data', onKey)
      input.setRawMode(Boolean(wasRaw))
      input.pause()
    }
    process.off('SIGINT', close)
    process.off('SIGTERM', close)
  }
}
