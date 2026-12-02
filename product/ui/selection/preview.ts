import { selectionQuoteMaxLength, type SelectionReference } from '../../selection-reference.js'
import css from './SelectionPopover.module.css'

export async function copyPlainText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* Fall back to hidden textarea copy for non-secure LAN HTTP origins. */
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    area.style.pointerEvents = 'none'
    document.body.append(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

let activeDialog: HTMLDialogElement | null = null

export function openSelectionPreview(target: SelectionReference): void {
  activeDialog?.close()
  activeDialog?.remove()
  const dialog = document.createElement('dialog')
  dialog.className = css.preview
  dialog.setAttribute('data-huohuo-selection-ignore', '')
  dialog.setAttribute('aria-label', `摘录详情：${target.sourceLabel}`)

  const box = document.createElement('div')
  box.className = css.previewBox

  const head = document.createElement('div')
  head.className = css.previewHead
  const headText = document.createElement('div')
  const title = document.createElement('h2')
  title.textContent = `页面摘录 · ${target.sourceLabel}`
  headText.append(title)
  if (target.pageTitle) {
    const sub = document.createElement('p')
    sub.className = css.previewSub
    sub.textContent = target.pageTitle
    headText.append(sub)
  }
  head.append(headText)
  box.append(head)

  if (target.truncated && target.originalLength) {
    const notice = document.createElement('p')
    notice.className = css.previewNotice
    notice.textContent = `原选中内容共 ${target.originalLength} 字，为控制上下文长度已截取前 ${selectionQuoteMaxLength} 字。`
    box.append(notice)
  }

  const body = document.createElement('blockquote')
  body.className = css.previewBody
  body.textContent = target.text
  box.append(body)

  if (target.context) {
    const ctx = target.context
    const panel = document.createElement('div')
    panel.className = css.previewContext
    const label = document.createElement('p')
    label.className = css.previewContextTitle
    label.textContent = '随附给火火的页面上下文'
    panel.append(label)

    const list = document.createElement('dl')
    list.className = css.previewMeta
    const addRow = (key: string, value?: string) => {
      if (!value) return
      const dt = document.createElement('dt')
      dt.textContent = key
      const dd = document.createElement('dd')
      dd.textContent = value
      list.append(dt, dd)
    }
    if (ctx.entity) {
      const kindMap = { strategy: '策略', mandate: '委托', security: '证券', evidence: '留存资料' }
      const parts = [
        kindMap[ctx.entity.kind],
        ctx.entity.name,
        ctx.entity.code,
        ctx.entity.id,
        ctx.entity.revision !== undefined ? `版本 ${ctx.entity.revision}` : undefined,
      ].filter(Boolean)
      addRow('关联对象', parts.join(' · '))
      if (ctx.entity.securities?.length) addRow('关联标的', ctx.entity.securities.join('、'))
      if (ctx.entity.provider) addRow('资料来源', ctx.entity.provider)
      if (ctx.entity.tool) addRow('火火工具', ctx.entity.tool)
    }
    if (ctx.section && ctx.section !== target.pageTitle) addRow('所在区块', ctx.section)
    if (ctx.column) addRow('所在列', ctx.column)
    if (ctx.row) {
      for (const [k, v] of Object.entries(ctx.row)) addRow(k, v)
    }
    if (ctx.surrounding) addRow('紧邻语境', ctx.surrounding)
    if (list.childElementCount) {
      panel.append(list)
      box.append(panel)
    }
  }

  const foot = document.createElement('div')
  foot.className = css.previewFoot
  const copy = document.createElement('button')
  copy.type = 'button'
  copy.className = css.previewButton
  copy.textContent = '复制摘录'
  copy.onclick = () => {
    void copyPlainText(target.text).then((ok) => {
      copy.textContent = ok ? '已复制' : '复制失败'
    })
  }
  const close = document.createElement('button')
  close.type = 'button'
  close.className = `${css.previewButton} ${css.previewClose}`
  close.textContent = '关闭'
  close.onclick = () => dialog.close()
  foot.append(copy, close)
  box.append(foot)

  dialog.append(box)
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close()
  })
  dialog.addEventListener('close', () => {
    if (activeDialog === dialog) activeDialog = null
    dialog.remove()
  })
  document.body.append(dialog)
  activeDialog = dialog
  dialog.showModal()
}
