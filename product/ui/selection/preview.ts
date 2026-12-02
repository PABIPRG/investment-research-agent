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
