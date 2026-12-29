import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export function redact(text) {
  return String(text).replace(
    /([?&]token=|bearer\s+|(?:api_key|user_token|worker_token|access_token)["']?\s*[:=]\s*["']?)[^\s"'&]+/gi,
    '$1***',
  )
}
// Python reports the whole Node file list in CalledProcessError. Keep the
// failed assertion ahead of the runner arguments, even for a very long list.
export function failureExcerpt(text) {
  const cause = text.includes('subprocess.CalledProcessError:')
    ? text.split('Traceback (most recent call last):').at(0)
    : text
  const diagnostic = redact(cause || text).trim()
  return diagnostic.length <= 4000
    ? diagnostic
    : diagnostic.slice(0, 500) + '\n…\n' + diagnostic.slice(-3400)
}
export function results(kind, text) {
  const total = (regex) =>
    [...text.matchAll(regex)].reduce((sum, match) => sum + Number(match[1]), 0)
  const skipped = kind === 'python' ? total(/skipped=(\d+)/g) : total(/^(?:#|ℹ) skipped (\d+)/gm)
  const passed =
    kind === 'python' ? total(/^Ran (\d+) tests?\b/gm) - skipped : total(/^(?:#|ℹ) pass (\d+)/gm)
  if (passed <= 0) throw Error('未读取到 ' + kind + ' 测试通过数')
  return passed + ' 项通过' + (skipped ? ' · ' + skipped + ' 项跳过' : '')
}

const captions = {
  'strategy-board-desktop': '按板块创建',
  'strategy-board-mobile': '窄屏填写板块',
  'strategy-composed-zoom': '组合条件放大 150% 后输入',
  'strategy-board-dark': '深色模式',
  'strategy-calendar-dark': '窄屏选择日期',
  'strategy-board-review': '确认当前名单',
  'strategy-review-end': '确认页底部操作',
  'strategy-board-detail': '正向跟踪限制',
  'strategy-conditions': '组合入场条件',
  'strategy-exits-mobile': '窄屏调整离场条件',
  'strategy-stock-review': '核对股票与规则',
  'strategy-minute-dates-mobile': '窄屏选择分钟行情起始日',
  'strategy-schedule-length': '后台计划的七年样本',
  'strategy-minute-costs': '5 分钟长区间回测费用',
  'strategy-minute-report': '跨周期报告',
  'strategy-history-review': '核对历史名单有效期',
  'strategy-history-costs': '历史区间与费用',
  'strategy-history-report': '板块回测报告',
  'strategy-inventory': '重启后的策略列表',
  'strategy-chat-receipt': '聊天回测与样本外结论',
  'awaiting-source': '旧策略等待绑定来源',
  'strategy-quick-pick': '组合条件与自选中的 ETF',
  'strategy-zoom': '150% 放大输入与操作栏',
  'strategy-family': '策略家族和证券列表',
  'strategy-family-mobile': '手机查看策略家族',
  ...Object.fromEntries(
    [1440, 1024, 800, 768, 740, 390, 360, 320].map((width) => [
      'strategy-layout-' + width,
      '策略列表 · ' + width + ' px',
    ]),
  ),
  examples: '示例策略',
  guide: '制作指引',
  'mobile-examples': '窄屏示例策略',
  'mobile-guide': '窄屏制作指引',
  'mobile-install': '确认安装',
  backtest: '自制策略回测',
  questionnaire: '问卷',
  'strategy-pack': '选择策略包',
  'strategy-compact': '手工录入',
  channels: '通知渠道',
  save: '保存委托',
  reused: '重试复用回执',
  'unsupported-phone': '未接入的指数',
  'index-approval-phone': '窄屏确认指数委托',
  'index-source-review': '核对来源',
  'index-stale': '过期提示',
  'index-reminders': '提醒列表',
  'index-edit': '编辑委托',
  'index-reminder-restored': '返回原提醒',
  'index-card': '指数委托详情',
  'index-saved': '编辑后保存',
  'index-history': '改约前的历史',
  'index-evidence': '查看历史依据',
}
export async function collectPictures(dir, out, group, before) {
  const pictures = []
  await mkdir(join(out, group), { recursive: true })
  for (const file of await readdir(dir, { withFileTypes: true })) {
    if (!file.isFile() || before.has(file.name) || !/^[a-z0-9-]+\.png$/.test(file.name)) continue
    const name = file.name.slice(0, -4)
    const base = name in captions ? name : name.replace(/-(light|dark)$/, '')
    const title = captions[base] ?? (name.endsWith('failure') ? '失败现场' : name)
    const caption = title + (name === base ? '' : name.endsWith('dark') ? ' · 深色' : ' · 浅色')
    await copyFile(join(dir, file.name), join(out, group, file.name))
    pictures.push({ file: group + '/' + file.name, caption })
  }
  const order = Object.values(captions)
  return pictures.sort(
    (a, b) =>
      order.indexOf(a.caption.replace(/ · (浅色|深色)$/, '')) -
      order.indexOf(b.caption.replace(/ · (浅色|深色)$/, '')),
  )
}

const esc = (text) =>
  redact(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
function checkList(checks) {
  const lines = (values) =>
    '<ul>' + values.map((check) => '<li>' + esc(check) + '</li>').join('') + '</ul>'
  if (checks.length <= 5) return lines(checks)
  return (
    lines(checks.slice(0, 3)) +
    '<details><summary>展开其余 ' +
    (checks.length - 3) +
    ' 组检查</summary>' +
    lines(checks.slice(3)) +
    '</details>'
  )
}
export async function save(report, out) {
  const steps = report.steps
  const pictures = steps.flatMap((x) => x.images)
  const first = steps.findIndex((x) => !x.passed)
  const result = report.passed
    ? '全部通过'
    : first < 0
      ? '未完成'
      : '未通过 · ' + steps[first].label
  const summary = steps
    .map(
      (s) => `<li class="status" data-ok="${s.passed}"><span>${s.passed ? '通过' : '停止'}</span>
    <b>${esc(s.label)}${s.skipped?.length ? '<small>' + s.skipped.map(esc).join(' · ') + '</small>' : ''}</b><span>${esc(s.summary ?? (s.images.length ? s.images.length + ' 张实拍' : ''))}</span><time>${s.seconds} 秒</time></li>`,
    )
    .join('')
  const galleries = steps.filter((x) => x.images.length || x.checks.length)
  const sections = galleries
    .map(
      (s, i) => `<section id="set${i}"><h2>${esc(s.label)}</h2>
    ${checkList(s.checks)}
    <div class="gallery">${s.images.map((x) => `<a class="photo" href="${esc(x.file)}"><img src="${esc(x.file)}" loading="lazy" alt="${esc(x.caption)}"><span>${esc(x.caption)}</span></a>`).join('')}</div>
    </section>`,
    )
    .join('')
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>火火 · 策略验收</title>
<style>
:root{color-scheme:light dark;--ink:#131719;--text:#555f6e;--paper:#fff;--muted:#f5f6f8;--line:#e2e5ea;--link:#305bd6;--green:#067455;--red:#ab442c}
@media(prefers-color-scheme:dark){:root{--ink:#eceff2;--text:#a6adb6;--paper:#17191c;--muted:#22262b;--line:#373d45;--link:#95b5ff;--green:#73d9b5;--red:#ff9e79}}
*{box-sizing:border-box}body{margin:0 auto;padding:36px 24px 80px;max-width:1120px;background:var(--paper);color:var(--ink);font:14px/1.65 system-ui,sans-serif}
small{display:block;font-size:12px;font-weight:400;color:var(--text)}h1{font-size:26px;margin:8px 0}h2{font-size:19px;margin:0 0 8px}p,ul,time{color:var(--text)}ul{padding-left:20px}
header strong,.status span:first-child{color:var(--green)}[data-ok="false"] span:first-child,header strong[data-ok="false"]{color:var(--red)}
ol{list-style:none;padding:0;margin:20px 0}.status{display:grid;grid-template-columns:48px 1fr auto 80px;gap:8px;align-items:center;padding:9px 0;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}time{text-align:right}
details{margin:0 0 16px}summary{cursor:pointer;color:var(--link)}nav{display:flex;gap:18px;overflow-x:auto;position:sticky;top:0;background:var(--paper);border-bottom:1px solid var(--line);white-space:nowrap;padding:14px 0}
a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}section{scroll-margin-top:60px;padding-top:30px}.gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,275px),1fr));gap:20px}
.photo{color:var(--ink)}.photo img{width:100%;height:210px;object-fit:contain;background:var(--muted);border:1px solid var(--line);border-radius:14px;display:block;margin-bottom:6px}
dialog{border:0;border-radius:18px;background:var(--paper);color:inherit;padding:12px;max-width:96vw;max-height:96dvh}dialog::backdrop{background:#000b}
dialog img{max-height:calc(94dvh - 116px);max-width:calc(96vw - 24px);display:block;object-fit:contain;margin:auto}
footer{display:flex;gap:8px;align-items:center;justify-content:center;flex-wrap:wrap;margin-top:12px}button{font:inherit;border:0;background:var(--muted);border-radius:10px;padding:7px 12px;color:inherit;cursor:pointer}
@media(max-width:600px){body{padding:22px 16px 60px}.status{grid-template-columns:36px 1fr auto;gap:4px}.status span:nth-child(3){grid-column:2}.status time{grid-row:1;grid-column:3}}
</style><body><header><strong data-ok="${report.passed}">${esc(result)}</strong><h1>火火 · 策略验收</h1>
<p>${esc(report.mode)}测试 · ${pictures.length} 张实拍 · ${esc(new Date(report.started).toLocaleString('zh-CN', { hour12: false }))}<br>本地 DSH 界面，受控模型与模拟行情。回测数字仅供核对流程。</p></header>
<ol>${summary}</ol>${galleries.length ? `<nav>${galleries.map((s, i) => `<a href="#set${i}">${esc(s.label)}</a>`).join('')}</nav>` : ''}
${sections}
<dialog aria-label="查看实拍"><img alt=""><footer><button id="prev">上一张</button><a target="_blank" rel="noopener">原图</a><button id="next">下一张</button><button id="close">关闭</button></footer></dialog>
<script>
const dlg=document.querySelector('dialog'),imgs=[...document.querySelectorAll('.photo')],photo=dlg.querySelector('img'),link=dlg.querySelector('a')
let current=0
function show(n){
  current=(n+imgs.length)%imgs.length
  const src=imgs[current]
  link.href=photo.src=src.href
  photo.alt=src.textContent
  link.textContent=(current+1)+' / '+imgs.length+' · '+src.textContent+' · 原图'
  if(!dlg.open)dlg.showModal()
}
imgs.forEach((el,i)=>el.onclick=e=>{if(e.ctrlKey||e.metaKey||e.shiftKey)return;e.preventDefault();show(i)})
dlg.querySelector('#prev').onclick=()=>show(current-1)
dlg.querySelector('#next').onclick=()=>show(current+1)
dlg.querySelector('#close').onclick=()=>dlg.close()
dlg.onkeydown=e=>{if(e.key==='ArrowRight')show(current+1);if(e.key==='ArrowLeft')show(current-1)}
</script></body></html>`
  await writeFile(
    join(out, 'report.json'),
    JSON.stringify(report, (_, value) => (typeof value === 'string' ? redact(value) : value), 2) +
      '\n',
  )
  await writeFile(join(out, 'index.html'), html)
}
