import { expressionScale } from '../../product/ui/assets/companion/study-motion.js'
import { studyKeys } from '../../product/ui/assets/companion/motion-sampling.js'
import { levelLabel } from '../../product/ui/reminders/emphasis'
import {
  isNotice,
  labels,
  type Research,
  type Scene,
  type Notice,
  type current,
} from './statechart'

const copy: Record<Research, [string, string]> = {
  idle: ['等你来聊', '今天想一起研究什么？'],
  listening: ['凑近听你说', '“帮我看看这两家公司，最近有什么变化？”'],
  thinking: ['想一想', '我先想想，从哪几份资料查起。'],
  working: ['埋头整理', '我把需要核对的材料放在一起。'],
  finance: ['低头核数字', '核对近 3 期财报，看看前后的数字能不能对上。'],
  filings: ['抬头找线索', '查阅近 7 天公告，确认有没有新变化。'],
  comparison: ['左右对照', '用同一套指标，对比两家公司的表现。'],
  speaking: ['说给你听', '我把两家公司的差异和出处放在一起了。'],
  awaiting_reply: ['等你拿主意', '接下来，你想先看现金流还是利润？'],
  sigh: ['轻轻叹气', '这次没能读到资料，我先停一下。'],
}
const poses: Record<string, string> = {
  nibble: '咬着笔想一想',
  ponder: '转笔想问题',
  review: '甩甩头，再看一遍',
  write: '记一行，理一理',
  check: '逐项打勾',
  pause: '伸个懒腰再继续',
  sum: '逐行数一数',
  verify: '探头核对账本',
  'look-up': '踮脚找新消息',
  scan: '等等，翻回上一页',
  'left-first': '两边掂一掂',
  'right-first': '左右找平衡',
}
const examples: Record<Notice, [string, string, string]> = {
  clue: ['有空再看', '自选股到了提醒价', '当前 12.00 元，达到你设置的观察价。'],
  opportunity: ['尽快查看', '进入低吸观察区', '当前 9.85 元，低于观察价 10.00 元。'],
  risk: ['现在核对', '持仓触及止损线', '9.40 元'],
  focus: ['现在核对', '持仓跌破止损线', '9.20 元'],
}
export const el = (id: string) => document.getElementById(id)!
type Size = 'old' | 'now' | 'detail'
// Match the actual chat break point. Reminder cards use their own available space.
export const phone = matchMedia('(max-width: 600px)')
export function resize(scene: Scene, size: Size) {
  const narrow = phone.matches
  const [anchor, old, now] = isNotice(scene)
    ? (['提醒', 144, 189] as const)
    : scene === 'idle'
      ? (['首页', narrow ? 84 : 112, narrow ? 112 : 154] as const)
      : scene === 'awaiting_reply'
        ? (['待回复', narrow ? 64 : 86, narrow ? 91 : 119] as const)
        : (['聊天', narrow ? 44 : 62, narrow ? 70 : 98] as const)
  const height = { old, now, detail: 280 }[size]
  const preview = el('preview')
  preview.dataset.sizeMode = size
  preview.toggleAttribute('data-notice', isNotice(scene))
  preview.style.setProperty('--height', height + 'px')
  el('scale').textContent = anchor + ' ' + (size === 'detail' ? old + ' → ' + now : height) + ' px'
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-size]'))
    b.setAttribute('aria-pressed', String(b.dataset.size === size))
}
type Frame = ReturnType<typeof current>
export function caption({ scene, waiting, moving }: Frame, variant: string) {
  const notice = isNotice(scene)
  const keys: string[] = studyKeys(scene)
  const index = keys.indexOf(variant)
  const count = index < 0 ? '' : '  ' + (index + 1) + '/' + keys.length
  el('status').textContent = moving
    ? '收到提醒'
    : waiting
      ? '等待查看'
      : notice
        ? { clue: '轻敲提醒', opportunity: '发现机会', risk: '警觉靠近', focus: '边缘聚焦' }[scene]
        : '火火 · ' + labels[scene] + count
  el('research').hidden = notice
  el('notice').hidden = !notice
  el('again').textContent = variant && poses[variant] ? '换个动作' : '重播'
  if (notice) {
    const level = scene === 'focus' ? 'risk' : scene
    const [pace, message, body] = examples[scene]
    el('notice').dataset.reminderLevel = level
    el('level').textContent = levelLabel[level]
    el('pace').textContent = pace
    el('message').textContent = message
    el('facts').hidden = level !== 'risk'
    el('detail').hidden = level === 'risk'
    el('price').textContent = el('detail').textContent = body
  } else {
    const [title, line] = copy[scene]
    el('pose').textContent = poses[variant] || title
    el('line').textContent = line
  }
}

// Keep the single 3D canvas mounted during the trip to the notice and back.
export function travel(from: DOMRect, arriving: boolean) {
  const figure = el('figure')
  const to = figure.getBoundingClientRect()
  if (!to.width || !from.width) return
  const move =
    'translate(' +
    (from.left - to.left) +
    'px,' +
    (from.top - to.top) +
    'px) scale(' +
    from.width / to.width +
    ')'
  figure.animate([{ transform: move }, { transform: 'none' }], {
    duration: 450,
    delay: arriving ? 100 : 0,
    fill: 'backwards',
    easing: 'cubic-bezier(.2,.8,.2,1)',
  })
}

// Plot the exact authored entry envelope, including the comparison's second beat.
export function curve({ motion }: Frame, still: boolean) {
  const scaleAt = (ms: number) => expressionScale(motion, ms / 1000) - 1
  const y = (t: number) => (30 - 132 * scaleAt(t)).toFixed(2)
  const samples = Array.from({ length: 169 }, (_, i) => i * 20)
  const peak = Math.max(...samples.map(scaleAt))
  el('beat').hidden = still || peak === 0
  el('peak').textContent = '靠近 +' + Number((peak * 100).toFixed(1)) + '%'
  el('wave').setAttribute('d', 'M' + samples.map((ms, i) => i + ' ' + y(ms)).join(' L'))
  return (elapsed: number) => {
    if (still || !peak || elapsed > 3450) return
    el('dot').setAttribute('cx', String(Math.min(168, elapsed / 20)))
    el('dot').setAttribute('cy', y(elapsed))
  }
}
