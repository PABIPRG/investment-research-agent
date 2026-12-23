import type { Context } from '@deepseek-ai/cordis'
import type { WebStartupValues } from '@deepseek-ai/dsh-web-app/startup'
import type {} from '@deepseek-ai/dsh-web-app'
import type {} from '@deepseek-ai/dsh-cmdline'
import { launchEnvironmentOf, launchedThroughSsh } from '@deepseek-ai/dsh-launch-environment'
import { setImmediate } from 'node:timers/promises'
import { openBrowser } from '../../distribution/bootstrap/control.js'
import {
  claimProfile,
  fixedLoopbackPortBusy,
  type InstanceHandler,
} from '../../distribution/profile-instance.js'
import { webEntryUrl } from '../ui/dsh/web-host.js'
import { browserLoginUrl } from '../ui/notification-entry/target.js'

export const name = 'huohuo-launch'
// Wait for workspace startup before requesting appExit. Disposing midway through
// workspace initialization can otherwise keep the duplicate CLI alive until timeout.
export const inject = ['profileContext', 'webStartup', 'workspaceRegistry', 'appExit', 'appReady']

export function reopenHomepage(ctx: Context, open = openBrowser): InstanceHandler {
  let opening: Promise<'opened' | 'failed'> | undefined
  async function handoff(): Promise<'opened' | 'failed'> {
    try {
      const server = ctx.webServer
      const root = new URL(ctx.webApp.getAdvertisedUrl())
      if (
        !['http:', 'https:'].includes(root.protocol) ||
        !['127.0.0.1', '[::1]', 'localhost'].includes(root.hostname) ||
        root.href !== root.origin + '/' ||
        root.origin !== new URL(server.getOrigin()).origin ||
        Number(root.port || (root.protocol === 'https:' ? 443 : 80)) !== server.port
      )
        return 'failed'
      const url = new URL(webEntryUrl(ctx, root.href))
      if (browserLoginUrl(url.pathname + url.search, root.origin) !== url.href) return 'failed'
      await open(url.href)
      return 'opened'
    } catch {
      // OS errors can include the full command (and its login URL).
      return 'failed'
    }
  }
  return async (request) => {
    if (request.port && request.port !== ctx.webServer.port) return 'different'
    if (!request.open) return 'running'
    opening ??= handoff().finally(() => {
      opening = undefined
    })
    return opening
  }
}

const notice = {
  running: '火火已在运行。',
  opening: '火火正在启动，稍后会自动打开首页。',
  opened: '火火已在运行，已打开现有首页。',
  different:
    '火火已在另一个端口运行。请直接运行 dsh huohuo 打开它。如需换端口，请先在原终端按 Ctrl+C 停止火火。',
  failed: '火火已在运行，但未能自动打开浏览器。请使用原终端打印的完整登录网址。',
  unavailable:
    '暂时无法确认已有火火的状态。请稍后重试。若旧版火火仍在运行，请先在原终端按 Ctrl+C 停止它。',
}

async function finish(ctx: Context, message: string, ok = false) {
  if (ok) console.log(message)
  else console.error(message)
  ctx.appExit!(ok ? 0 : 2)
  // Let DSH dispose this tree before its required-service audit runs.
  await setImmediate()
}

export async function apply(ctx: Context) {
  if (ctx.profileContext.name !== 'huohuo') {
    ctx.provide('huohuoLaunch', { defaultPort: 3080 })
    return
  }
  const startup: WebStartupValues = ctx.get('webStartup')
  const remote = launchedThroughSsh(launchEnvironmentOf(ctx))
  const claim = await claimProfile(ctx.profileContext.dir, {
    open: startup.openBrowser && !remote,
    port: startup.port,
    startedAt: performance.timeOrigin,
  }).catch(() => ({ kind: 'unavailable' }) as const)
  if (claim.kind === 'owner') {
    // Check only after attempting reuse. The existing instance can itself
    // be the listener on the requested port.
    if (await fixedLoopbackPortBusy(startup.port, startup.host)) {
      await claim.close()
      return finish(
        ctx,
        `火火无法启动，端口 ${startup.port} 已被占用。请运行 dsh huohuo 自动选择空闲端口，或用 --port 指定其他端口。`,
      )
    }
    ctx.effect(() => claim.close)
    // The server depends on huohuoLaunch, so only its child can inject the
    // eventual Web services. Follow replacement services on profile reload.
    let active: InstanceHandler | undefined
    ctx.inject(['webServer', 'webApp', 'connection'], (web) => {
      const handler = reopenHomepage(web)
      active = handler
      return () => {
        if (active === handler) active = undefined
      }
    })
    ctx.effect(() =>
      ctx.appReady!.onReady(() => {
        const readyAt = Date.now()
        claim.ready(async (request) => {
          if (!active) return 'unavailable'
          if (remote && request.open) return 'failed'
          // DSH already opens the initial page. Coalesce only commands started
          // before readiness, without dropping an intentional later reopen.
          if (
            startup.openBrowser &&
            request.open &&
            request.startedAt &&
            request.startedAt <= readyAt
          ) {
            const state = await active({ ...request, open: false })
            return state === 'running' ? 'opening' : state
          }
          return active(request)
        })
      }),
    )
    ctx.provide('huohuoLaunch', { defaultPort: 0 })
    return
  }

  const ok = claim.kind === 'opened' || claim.kind === 'running' || claim.kind === 'opening'
  return finish(ctx, notice[claim.kind], ok)
}
