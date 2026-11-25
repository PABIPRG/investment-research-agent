/** Fixed 0.2.1-rc.2 compatibility. Remove when DSH exposes composer chrome/file APIs.
 * Never search the document globally or choose an ambiguous file input. */
export const composerDshVersion = '0.2.1-rc.2'
const productHint = '向火火提问，输入 @ 引用委托'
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
export function mountRc2Composer(root: HTMLElement, translate: (key: string) => string) {
  const tagged = new Set<HTMLElement>()
  const placeholders = new Set<HTMLElement>()
  const editors = new Set<HTMLElement>()
  const update = () => {
    for (const element of tagged) delete element.dataset.huohuoNativeAdd
    tagged.clear()
    const hint = translate('placeholder.default')
    for (const placeholder of root.querySelectorAll<HTMLElement>('[data-composer-placeholder]')) {
      if (placeholder.textContent !== hint) continue
      placeholder.textContent = productHint
      placeholders.add(placeholder)
    }
    for (const editor of root.querySelectorAll<HTMLElement>(
      '[contenteditable][data-placeholder]',
    )) {
      if (editor.dataset.placeholder !== hint) continue
      editor.dataset.placeholder = productHint
      if (editor.getAttribute('aria-label') === hint) editor.setAttribute('aria-label', productHint)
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
  update()
  return () => {
    observer.disconnect()
    for (const element of tagged) delete element.dataset.huohuoNativeAdd
    const original = translate('placeholder.default')
    for (const element of placeholders)
      if (element.textContent === productHint) element.textContent = original
    for (const element of editors) {
      if (element.dataset.placeholder === productHint) element.dataset.placeholder = original
      if (element.getAttribute('aria-label') === productHint)
        element.setAttribute('aria-label', original)
    }
  }
}
