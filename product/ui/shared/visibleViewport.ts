// Fired after the shell and native dialogs have adopted the new bounds.
export const viewportChange = 'huohuo-viewport-change'

/** Coordinates for fixed elements and getBoundingClientRect(). Browser chrome
 * can change both JS heights before the layout viewport catches up. A keyboard
 * can instead pan just the visual viewport within a larger layout viewport. */
export function visibleViewport() {
  const root = document.documentElement
  const style = getComputedStyle(root)
  const safe = (edge: string) => parseFloat(style.getPropertyValue('--hh-safe-' + edge)) || 0
  const v = window.visualViewport
  const x = Math.max(0, v?.offsetLeft ?? 0)
  const y = Math.max(0, v?.offsetTop ?? 0)
  // Intersect with the safe edges, rather than subtracting the home indicator
  // a second time from space already occupied by the keyboard.
  const endX = Math.min(x + innerWidth, Math.max(root.clientWidth, innerWidth))
  const endY = Math.min(y + innerHeight, Math.max(root.clientHeight, innerHeight))
  const left = Math.max(x, safe('left'))
  const toolbar = parseFloat(style.getPropertyValue('--hh-toolbar-top')) || 0
  const top = Math.max(y, safe('top'), toolbar)
  const right = Math.min(x + (v?.width ?? innerWidth), endX - safe('right'))
  const bottom = Math.min(y + (v?.height ?? innerHeight), endY - safe('bottom'))
  const zoomed = Math.abs((v?.scale ?? 1) - 1) > 0.01
  return { left, top, right, bottom, width: right - left, height: bottom - top, zoomed }
}
