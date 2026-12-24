import { useContext, useLayoutEffect } from 'react'
import { PreviewContext } from '../dsh/EvidencePane.js'
import { text } from '../i18n/runtime.js'

type Presented = { path: string; seq: number; index: number }
type Owner = {
  sessionId: string
  seq: number
  turn: {
    turn: number
    data: { get(key: 'deliverables'): { presented?: readonly Presented[] } | undefined }
  }
}

const fileSuffix =
  /[/\\]\.huohuo-deliverables[/\\][a-f0-9]{64}[/\\]([^/\\]+\.(?:svg|html|csv|json|xlsx))$/
const previewable = /\.(?:svg|html)$/
const originalPath = new WeakMap<HTMLButtonElement, string>()

/** Keep the full identity for DSH disambiguation without reading a workspace
 * path aloud or showing it as a tooltip in the chat. */
export function labelFileMention(button: HTMLButtonElement) {
  const path = fileSuffix.test(button.title) ? button.title : originalPath.get(button)
  if (!path) return
  const name = path.match(fileSuffix)?.[1]
  if (!name) return
  originalPath.set(button, path)
  if (button.title !== name) button.title = name
  const label = text(previewable.test(name) ? 'file.viewName' : 'file.locate', { name })
  if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label)
}

function locateDownload(root: HTMLElement, path: string, turn: number) {
  const sameTurn = (el: Element) =>
    el.closest<HTMLElement>('[data-chat-turn]')?.dataset.chatTurn === String(turn)
  const locate = () => {
    const card = [
      ...root.querySelectorAll<HTMLButtonElement>('[data-presented-file] > button[title]'),
    ].find((el) => sameTurn(el) && el.title === path)?.parentElement
    const download = card?.querySelector<HTMLButtonElement>('[data-huohuo-download]')
    if (!download) return false
    download.focus({ preventScroll: true })
    download.scrollIntoView({ block: 'center', inline: 'nearest' })
    return true
  }
  if (locate()) return
  // DSH only mounts the first four cards until the user opens the group.
  const toggle = [
    ...root.querySelectorAll<HTMLButtonElement>(
      '[data-presented-files-row] + button[aria-expanded="false"]',
    ),
  ].find(sameTurn)
  if (toggle) {
    toggle.click()
    requestAnimationFrame(locate)
  }
}

/** DSH resolves inline filenames, including ambiguous basenames, before it
 * renders a button. Match that button to this turn's own presentation event.
 * Only the event coordinates, never the title/path, go to the file reader. */
export function FileMentions({ sessionId, turn, seq }: Owner) {
  const preview = useContext(PreviewContext)
  const files = turn.data.get('deliverables')?.presented
  useLayoutEffect(() => {
    if (!preview || !files?.length) return
    const links = new Map<string, string>()
    for (const file of files) {
      if (file.seq >= seq || ![0, 1].includes(file.index) || !fileSuffix.test(file.path)) continue
      const params = new URLSearchParams({
        sessionId,
        seq: String(file.seq),
        index: String(file.index),
      })
      links.set(file.path, '?' + params)
    }
    if (!links.size) return
    const open = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return
      const trigger = event.target.closest<HTMLButtonElement>('code > button[title]')
      const root = trigger?.closest<HTMLElement>('[data-huohuo-session]')
      if (
        !trigger ||
        !root ||
        root.dataset.huohuoSession !== sessionId ||
        trigger.closest<HTMLElement>('[data-chat-turn]')?.dataset.chatTurn !== String(turn.turn)
      )
        return
      const original = originalPath.get(trigger)
      const path =
        original && original.match(fileSuffix)?.[1] === trigger.title ? original : trigger.title
      const actionUrl = links.get(path)
      if (!actionUrl) return
      event.preventDefault()
      event.stopPropagation()
      if (previewable.test(path)) preview.openFile(actionUrl, trigger)
      else locateDownload(root, path, turn.turn)
    }
    document.addEventListener('click', open, true)
    return () => document.removeEventListener('click', open, true)
  }, [preview, sessionId, turn.turn, seq, files])
  return null
}
