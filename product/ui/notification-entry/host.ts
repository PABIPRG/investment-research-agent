import type { Context } from '@deepseek-ai/cordis'
import { readFile } from 'node:fs/promises'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>查看提醒 · 火火</title><link rel="stylesheet" href="/huohuo/open.css"><script src="/huohuo/open.js" defer></script></head>
<body><main><p class="brand">火火 · 投研伙伴</p><h1>查看这次提醒</h1>
<p id="status" role="status" aria-live="polite">正在确认访问状态…</p>
<nav id="recovery" hidden aria-label="继续使用火火">
<a class="primary" href="/huohuo/open#huohuo-view=activity">前往动态</a>
<a href="/huohuo/open#huohuo-view=chat">返回火火首页</a>
</nav>
<section id="guidance" hidden aria-label="在常用浏览器查看">
<h2>在常用浏览器中打开火火</h2>
<p>请通过右上角菜单，选择「在浏览器中打开」，使用平时已登录火火的浏览器。</p>
<p>也可以复制访问链接，到常用浏览器粘贴打开。</p>
<button id="copy" type="button">复制这次提醒的链接</button>
<button id="retry" type="button">重新检查登录状态</button>
<p id="copy-status" role="status" aria-live="polite"></p>
<div id="manual-copy" hidden><label id="copy-label" for="reminder-url">这次提醒的链接</label>
<textarea id="reminder-url" readonly rows="3" spellcheck="false"></textarea>
<p>请选中上方链接，使用系统的复制菜单。</p></div>
</section>
<details id="login-help" hidden><summary>常用浏览器也未登录？</summary>
<p>如果另一浏览器已经登录火火，可在「设置 → 访问与登录」获取登录链接，在自己的新浏览器中打开，再回到本页重新检查登录状态。</p>
<p>如果所有浏览器都未登录，请向部署火火的人索取当前登录链接。</p>
<form id="auth" hidden><label for="credential">已有登录链接</label>
<p id="help">可在这里粘贴当前火火地址的完整登录链接。登录后自动继续访问。</p>
<input id="credential" name="credential" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="help" required maxlength="2048">
<button type="submit">登录并查看提醒</button></form>
</details>
<noscript><p>请启用 JavaScript 后重新打开本页，以完成认证并返回这次提醒。</p></noscript>
</main></body></html>`

/** Public presentation only. DSH continues to own every credential exchange and business API. */
export function installNotificationEntry(
  ctx: Context,
  assets = new URL('../../../../ui/', import.meta.url),
): void {
  const resources = [
    ['/huohuo/open', 'text/html; charset=utf-8', undefined],
    ['/huohuo/open.js', 'text/javascript; charset=utf-8', 'notification-entry.js'],
    ['/huohuo/open.css', 'text/css; charset=utf-8', 'notification-entry.css'],
  ] as const
  for (const [path, mime, asset] of resources) {
    const route: WebRoute = {
      kind: 'exact',
      path,
      handler: async (req, res) => {
        // Public static presentation must accept cross-site arrivals. Ask DSH to validate
        // only its configured Host here; do not reuse its API-only same-origin fence.
        // No Cookie, Origin or forwarding header can authorize business access here.
        const rejection = ctx.connection.requestRejection({ headers: { host: req.headers.host } })
        const status =
          rejection === 403
            ? 403
            : !['GET', 'HEAD'].includes(req.method ?? '')
              ? 405
              : new URL(req.url!, 'http://entry.invalid').search
                ? 400
                : 200
        res.writeHead(status, {
          'Content-Type': mime,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy':
            "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
          ...(status === 405 ? { Allow: 'GET, HEAD' } : {}),
        })
        if (req.method === 'HEAD' || status !== 200) {
          res.end()
          return
        }
        res.end(asset ? await readFile(new URL(asset, assets)) : html)
      },
    }
    ctx.effect(() => ctx.webServer.register(route))
  }
}
