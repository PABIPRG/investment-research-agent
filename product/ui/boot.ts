import type { IndexInjection } from '@deepseek-ai/dsh-host-webserver'
import { installBootProgress } from './boot-progress.js'

/** DSH owns downloads, startup and authentication; this only observes its loading presentation. */
export function bootInjections(): IndexInjection[] {
  return [
    {
      kind: 'style',
      text: `#huohuo-boot{position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;color-scheme:light dark;--boot-bg:light-dark(#fff,#151517);--boot-ink:light-dark(#0f1115,#f9fafb);--boot-track:light-dark(#eceff1,#343438);background:var(--boot-bg);color:var(--boot-ink);font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
#huohuo-boot .huohuo-boot-card{width:min(360px,calc(100vw - 48px));text-align:center}
#huohuo-boot h1{margin:0 0 28px;font-size:clamp(21px,2.6vw,30px);font-weight:500;white-space:nowrap}
#huohuo-boot progress{display:block;width:100%;height:6px;margin:18px 0 12px;border:0;border-radius:999px;overflow:hidden;accent-color:var(--boot-ink);background:var(--boot-track)}
#huohuo-boot progress::-webkit-progress-bar{background:var(--boot-track);border-radius:999px}
#huohuo-boot progress::-webkit-progress-value{background:var(--boot-ink);border-radius:999px}
#huohuo-boot [data-boot-detail],#huohuo-boot [data-boot-hint]{color:light-dark(#61666b,#b6b6ba);font-size:13px}
#huohuo-boot [data-boot-hint]{margin:18px 0 0}
#huohuo-boot button{margin-top:18px;padding:7px 16px;border:0;border-radius:12px;background:var(--boot-ink);color:var(--boot-bg);font:inherit;cursor:pointer}
#huohuo-boot button:focus-visible{outline:2px solid #4076ff;outline-offset:2px}
body:has(#huohuo-boot) [data-dsh-boot]{visibility:hidden}
@media(max-width:400px){#huohuo-boot h1{font-size:21px}}`,
    },
    {
      kind: 'html',
      placement: 'body',
      html: `<div id="huohuo-boot"><section class="huohuo-boot-card" aria-label="火火正在启动">
<h1>火火，你的投研好伙伴</h1>
<div role="status" aria-live="polite" data-boot-stage>正在准备界面资源</div>
<progress aria-label="界面资源加载进度"></progress>
<div data-boot-detail>首次打开时，浏览器需要加载界面资源</div>
<p data-boot-hint>界面就绪后会自动进入</p>
<button type="button" hidden>重新加载</button>
</section></div>`,
    },
    { kind: 'script', placement: 'body', text: `(${installBootProgress.toString()})()` },
  ]
}
