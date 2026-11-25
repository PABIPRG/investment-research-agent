import { access, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { control, currentLinks, openBrowser } from './control.js'
import { installationPaths, readInstallation, type Installation } from './install.js'
import { modeFile, readResidentMode, type ResidentMode } from './resident-mode.js'
import { hasResidentService, installResidentService, removeResidentService } from './service.js'
import { atomicJSON } from './state.js'

export async function stopResident(home: string, retainMode = false) {
  const registered = await hasResidentService(home)
  if (registered) await removeResidentService(home)
  if (!retainMode) await rm(modeFile(home), { force: true })
  return registered
}

export async function startResident(record: Installation, mode: ResidentMode, noOpen: boolean) {
  const { home, releaseDigest } = record
  if ((await readInstallation(home))?.releaseDigest !== releaseDigest)
    throw new Error('火火安装已变化，请重新启动。')
  const runtime = installationPaths(home, record.release).runtime
  try {
    await access(join(runtime, 'lib/distribution/pairing-server.js'))
  } catch {
    throw new Error('当前安装的火火版本尚不支持常驻，请先用此版本安装入口执行 upgrade。')
  }
  const previous = await readResidentMode(home)
  const registered = await hasResidentService(home)
  const running = await control(home, releaseDigest, 'status')
  if ((registered || running) && JSON.stringify(previous) !== JSON.stringify(mode)) {
    throw new Error('当前实例正在使用另一种启动方式。请先运行 stop，再启动所选模式。')
  }
  if (running && !registered) throw new Error('请先停止原来的前台实例，再启动后台常驻。')
  await atomicJSON(modeFile(home), mode)
  await installResidentService(home)
  for (let i = 0; i < 120; i++) {
    const links = await currentLinks(home, releaseDigest)
    if (links) {
      if (mode.mode === 'server' && !links.pairing)
        throw new Error('当前运行的实例没有启用服务器配对。')
      console.log('火火已在后台运行，关闭终端后会继续运行，开机后自动恢复。')
      if (mode.mode === 'server') {
        console.log(
          '在自己的电脑启动 dsh web，打开「设置 → 火火连接」，粘贴下面的配对链接（10 分钟内有效，仅可使用一次）：',
        )
        console.log(links.pairing)
      } else {
        console.log('在本机浏览器打开火火：' + links.web)
        console.log('使用自己的 DSH：进入「设置 → 火火连接」，选择本机目录 ' + home)
        if (!noOpen)
          await openBrowser(links.web).catch(() => console.log('请复制上面的完整地址到浏览器。'))
      }
      return
    }
    await delay(1000)
  }
  throw new Error(
    '常驻服务已登记，但火火尚未就绪。请运行 status 检查，再次运行同一启动命令可获取连接入口。',
  )
}
