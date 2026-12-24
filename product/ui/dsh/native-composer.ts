import { text, subscribeLocale } from '../i18n/runtime.js'
/** Never search the document globally or choose an ambiguous file input. */
export function nativeFileInput(anchor: HTMLElement): HTMLInputElement | undefined {
  const seat = anchor.closest('[data-composer-seat]')
  const files = seat?.querySelectorAll<HTMLInputElement>('input[type=file][hidden]')
  return files?.length === 1 ? files[0] : undefined
}
export function openNativeFiles(anchor: HTMLElement) {
  const file = nativeFileInput(anchor)
  if (!file || file.disabled) return false
  file.click()
  return true
}
export function mountDshComposer(root: HTMLElement, translate: (key: string) => string) {
  const tagged = new Set<HTMLElement>()
  const placeholders = new Set<Text>()
  const editors = new Set<HTMLElement>()
  const ownedHints = new Set<string>()
  const update = () => {
    const productHint = text('chat.placeholder')
    ownedHints.add(productHint)
    for (const element of tagged) delete element.dataset.huohuoNativeAdd
    tagged.clear()
    // React remounts its placeholder between drafts. Keep only live nodes.
    placeholders.clear()
    editors.clear()
    const hint = translate('placeholder.default')
    for (const placeholder of root.querySelectorAll<HTMLElement>('[data-composer-placeholder]')) {
      // In 0.3 the fallback is a React slot subtree. Replacing the container's
      // textContent detaches React's node and crashes the composer on first input.
      const walker = placeholder.ownerDocument.createTreeWalker(placeholder, NodeFilter.SHOW_TEXT)
      const leaf = walker.nextNode() as Text | null
      if (!leaf || walker.nextNode() || (leaf.data !== hint && !ownedHints.has(leaf.data))) continue
      if (leaf.data !== productHint) leaf.data = productHint
      placeholders.add(leaf)
    }
    for (const editor of root.querySelectorAll<HTMLElement>(
      '[contenteditable][data-placeholder]',
    )) {
      if (editor.dataset.placeholder !== hint && !ownedHints.has(editor.dataset.placeholder ?? ''))
        continue
      if (editor.dataset.placeholder !== productHint) editor.dataset.placeholder = productHint
      const label = editor.getAttribute('aria-label') ?? ''
      if (label === hint || ownedHints.has(label)) {
        if (label !== productHint) editor.setAttribute('aria-label', productHint)
      }
      editors.add(editor)
    }
    // Only replace the native control beside the same, uniquely identified file intake.
    for (const anchor of root.querySelectorAll<HTMLElement>('[data-huohuo-composer-menu]')) {
      const file = nativeFileInput(anchor)
      const candidates = [
        ...(file?.parentElement?.querySelectorAll<HTMLButtonElement>(
          'button[aria-haspopup=listbox]',
        ) || []),
      ].filter(
        (button) =>
          !anchor.contains(button) &&
          button.getAttribute('aria-label') === translate('input.commands'),
      )
      if (candidates.length !== 1) continue
      candidates[0].dataset.huohuoNativeAdd = ''
      tagged.add(candidates[0])
    }
  }
  const observer = new MutationObserver(update)
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['aria-label', 'data-placeholder'],
  })
  const stopLocale = subscribeLocale(update)
  update()
  return () => {
    stopLocale()
    observer.disconnect()
    for (const element of tagged) delete element.dataset.huohuoNativeAdd
    const original = translate('placeholder.default')
    for (const leaf of placeholders) if (ownedHints.has(leaf.data)) leaf.data = original
    for (const element of editors) {
      if (ownedHints.has(element.dataset.placeholder ?? '')) element.dataset.placeholder = original
      if (ownedHints.has(element.getAttribute('aria-label') ?? ''))
        element.setAttribute('aria-label', original)
    }
  }
}
