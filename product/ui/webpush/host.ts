import type { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { readFile } from 'node:fs/promises'
export const webPushManifest = {
  id: '/',
  name: '火火投研伙伴',
  short_name: '火火',
  lang: 'zh-CN',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#ffffff',
  theme_color: '#ffffff',
  icons: [{ src: '/huohuo/webpush/icon.png', sizes: '256x256', type: 'image/png', purpose: 'any' }],
}
export function installWebPushAssets(
  ctx: Context,
  scripts = new URL('../../../../ui/', import.meta.url),
  assets = new URL('../../../../product/ui/assets/', import.meta.url),
) {
  const resources = [
    ['/huohuo/webpush/sw.js', 'text/javascript; charset=utf-8', new URL('webpush-sw.js', scripts)],
    ['/huohuo/webpush/icon.png', 'image/png', new URL('brand.png', assets)],
    ['/huohuo/manifest.webmanifest', 'application/manifest+json; charset=utf-8', null],
  ] as const
  for (const [path, mime, file] of resources) {
    const route: WebRoute = {
      kind: 'exact',
      path,
      handler: async (req, res) => {
        const rejected = ctx.connection.requestRejection({ headers: { host: req.headers.host } })
        const status =
          rejected === 403
            ? 403
            : !['GET', 'HEAD'].includes(req.method ?? '')
              ? 405
              : new URL(req.url!, 'http://static.invalid').search
                ? 400
                : 200
        res.writeHead(status, {
          'Content-Type': mime,
          'Cache-Control': 'no-cache',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy':
            "default-src 'none'; script-src 'self'; connect-src 'none'; img-src 'self'; frame-ancestors 'none'",
          ...(status === 405 ? { Allow: 'GET, HEAD' } : {}),
        })
        if (status !== 200 || req.method === 'HEAD') {
          res.end()
          return
        }
        res.end(file ? await readFile(file) : JSON.stringify(webPushManifest))
      },
    }
    ctx.effect(() => ctx.webServer.register(route))
  }
  ctx.on('webserver/index-inject', (rows) =>
    rows.push({
      kind: 'html',
      placement: 'head',
      html: '<link rel="manifest" href="/huohuo/manifest.webmanifest"><link rel="apple-touch-icon" href="/huohuo/webpush/icon.png">',
    }),
  )
}
