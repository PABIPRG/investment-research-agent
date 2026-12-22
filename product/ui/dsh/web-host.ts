import type { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { IncomingMessage } from 'node:http'

// Only the fixed, public reminder and Web Push resources use these routes.
// DSH 0.3 checks Host and Origin before dispatch, even for anonymous routes.
// DSH 0.2 ignores auth and requires an explicit Host check in the handler.
export type PublicAssetRoute = WebRoute & { auth: 'anonymous' }

export function publicAssetStatus(ctx: Context, req: IncomingMessage) {
  const connection = ctx.connection
  if ('requestRejection' in connection && typeof connection.requestRejection === 'function') {
    const rejection = connection.requestRejection({ headers: { host: req.headers.host } })
    if (rejection !== undefined && rejection !== 401) return 403
  } else if (typeof connection.admit !== 'function') return 403
  if (!['GET', 'HEAD'].includes(req.method ?? '')) return 405
  return new URL(req.url!, 'http://static.invalid').search ? 400 : 200
}

type Entry = { label: string; url: string; open: boolean }

/** Ask the active host for its own Web entry, never read or mint credentials. */
export function webEntryUrl(ctx: Context, base: string): string {
  const connection = ctx.connection
  if ('authenticatedUrl' in connection && typeof connection.authenticatedUrl === 'function')
    return connection.authenticatedUrl(base)
  const entries: Entry[] = []
  // 0.3 moved URL generation into the authentication provider. Use the same
  // synchronous collection event as the Web launcher, with a fixed origin.
  const events = ctx as Context & {
    emit(
      server: Context['webServer'],
      event: 'webserver/entry-url',
      base: string,
      entries: Entry[],
    ): void
  }
  events.emit(ctx.webServer, 'webserver/entry-url', base, entries)
  const web = entries.filter((entry) => entry.open && entry.label === 'dsh web')
  if (web.length !== 1) throw Error('无法确认当前 DSH 登录入口。')
  return web[0].url
}
