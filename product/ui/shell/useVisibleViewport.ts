import { useLayoutEffect, useRef } from 'react'
import { viewportChange, visibleViewport } from '../shared/visibleViewport.js'

const textField =
  'textarea, input:not([aria-hidden="true"]):not([type=checkbox]):not([type=radio]), [contenteditable="true"]'

/** Share the same visible rectangle across the DSH frame, dialogs and portals.
 * Pinch zoom keeps the page pannable while dialogs follow the visible area. */
export function useVisibleViewport(drawerOpen: boolean) {
  const syncDrawer = useRef<(open: boolean) => void>()
  useLayoutEffect(() => {
    const root = document.documentElement
    const viewport = window.visualViewport
    let previous: ReturnType<typeof visibleViewport> | undefined
    let frame = 0
    let settle = 0
    // Closing the drawer pops a temporary history entry. A touch browser
    // can then report the whole screen while its toolbar still intercepts
    // taps. Sample the drawer itself, regardless of how it was dismissed.
    let inDrawer = false
    let beforeInput: { width: number; height: number } | undefined
    let snapshot:
      | { width: number; height: number; screenHeight: number; covered: boolean }
      | undefined
    // History traversal can reset the pinch scale. Compare unscaled heights.
    const unscaledHeight = () =>
      viewport ? Math.min(innerHeight, viewport.height * viewport.scale) : innerHeight
    const toolbarTop = () => {
      if (!viewport || !navigator.maxTouchPoints) return 0
      if (
        document.fullscreenElement ||
        matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches
      ) {
        snapshot = undefined
        return 0
      }
      if (snapshot && (innerWidth !== snapshot.width || screen.height !== snapshot.screenHeight))
        snapshot = undefined
      const height = unscaledHeight()
      const full = height >= screen.height - 1
      const editing = document.activeElement?.matches(textField)
      if (
        beforeInput &&
        (beforeInput.width !== innerWidth || (!editing && height >= beforeInput.height - 1))
      )
        beforeInput = undefined
      const inputHeight = beforeInput?.height ?? 0
      const keyboard = height < inputHeight - 1
      if (inDrawer && !(snapshot?.covered && (full || keyboard))) {
        // The keyboard may still be sliding away when the drawer opens.
        // Never count the space it occupied as part of the top toolbar.
        const available = Math.max(height, inputHeight)
        snapshot =
          available >= screen.height - 1 || available <= 0
            ? undefined
            : { width: innerWidth, height: available, screenHeight: screen.height, covered: false }
        return 0
      }
      if (!snapshot) return 0
      // Keep an existing correction when the keyboard shrinks either viewport.
      if (full) snapshot.covered = true
      else if (!snapshot.covered || (!keyboard && !editing)) return 0
      return viewport.offsetTop + (screen.height - snapshot.height) / viewport.scale
    }
    const settingsClick = (event: Event) => {
      // DSH reuses the same scroll container for every section. Reset just
      // that container on a new selection, leaving the page underneath alone.
      if (!(event.target instanceof Element)) return
      const tab = event.target.closest('.VOzbGW_navList button:not([aria-current="true"])')
      tab?.closest('.VOzbGW_panel')?.querySelector('.VOzbGW_options')?.scrollTo(0, 0)
    }
    const revealInput = () => {
      const field = document.activeElement
      if (!field || !previous) return
      if (previous.zoomed) {
        // Preserve pinch-pan and the page behind the modal. Move just the form
        // when the focused control would be clipped by its sticky footer.
        const body = field.closest<HTMLElement>('[data-detail-body]')
        const actions = field.closest('form')?.querySelector('[data-sticky-actions]')
        if (!body || !actions || !field.matches(textField)) return
        const rect = field.getBoundingClientRect()
        const top = body.getBoundingClientRect().top + 8
        const bottom = actions.getBoundingClientRect().top - 8
        if (rect.height > bottom - top) return
        if (rect.bottom > bottom) body.scrollTop += Math.ceil(rect.bottom - bottom)
        else if (rect.top < top) body.scrollTop -= Math.ceil(top - rect.top)
        return
      }
      const card = field.closest('[data-composer-card]')
      if (card) {
        card.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        return
      }
      if (field.matches(textField)) {
        field
          .closest('.VOzbGW_panel')
          ?.querySelector('.VOzbGW_navList [aria-current="true"]')
          ?.scrollIntoView({ block: 'nearest', inline: 'center' })
        field.scrollIntoView({ block: 'center', inline: 'nearest' })
      }
    }
    const fit = () => {
      const covered = toolbarTop()
      if (covered) root.style.setProperty('--hh-toolbar-top', covered + 'px')
      else root.style.removeProperty('--hh-toolbar-top')
      const bounds = visibleViewport()
      const { left, top, right, bottom, width, height, zoomed } = bounds
      if (width <= 0 || height <= 0) return
      if (
        previous &&
        previous.left === left &&
        previous.top === top &&
        previous.width === width &&
        previous.height === height &&
        previous.zoomed === zoomed
      )
        return
      const shrinking = previous && height < previous.height
      previous = bounds
      root.toggleAttribute('data-huohuo-short-viewport', height < 340)
      root.toggleAttribute('data-huohuo-zoomed', zoomed)
      root.style.setProperty(
        '--hh-dialog-inset',
        `${top}px calc(100% - ${right}px) calc(100% - ${bottom}px) ${left}px`,
      )
      root.style.setProperty('--hh-dialog-width', width + 'px')
      root.style.setProperty('--hh-dialog-height', height + 'px')
      // In an embedded browser the keyboard can shrink the window itself.
      // Do not recenter a long form on every small movement of the toolbar.
      if (shrinking && (height < 340 || (viewport && viewport.height < innerHeight - 1)))
        revealInput()
      window.dispatchEvent(new Event(viewportChange))
    }
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          fit()
        })
      // WebKit can send the last resize before the toolbar/keyboard animation
      // has committed its final dimensions, including on a restored page.
      clearTimeout(settle)
      settle = window.setTimeout(() => {
        if (!inDrawer && !document.activeElement?.matches(textField)) beforeInput = undefined
        fit()
        // Don't reserve space for an unrelated later change to full height.
        if (
          !inDrawer &&
          snapshot?.covered &&
          !root.style.getPropertyValue('--hh-toolbar-top') &&
          !document.querySelector('.VOzbGW_overlay')
        )
          snapshot = undefined
      }, 320)
    }
    const resize = () => {
      fit()
      schedule()
    }
    const focus = () => {
      if (
        root.hasAttribute('data-huohuo-short-viewport') ||
        (viewport && viewport.height < innerHeight - 1)
      )
        revealInput()
      schedule()
    }
    syncDrawer.current = (open) => {
      inDrawer = open
      resize()
    }
    // A delayed toolbar resize may arrive after popstate and the dialog's
    // close event. Only keep an unused measurement until the next interaction.
    const interaction = (event: Event) => {
      if (!viewport || !navigator.maxTouchPoints) return
      if (event.target instanceof Element && event.target.closest(textField))
        beforeInput ??= {
          width: innerWidth,
          height: snapshot?.covered ? snapshot.height : unscaledHeight(),
        }
      if (snapshot && !inDrawer && !snapshot.covered && !document.querySelector('.VOzbGW_overlay'))
        snapshot = undefined
    }
    const events = new AbortController()
    const options = { signal: events.signal, passive: true }
    document.addEventListener('pointerdown', interaction, { ...options, capture: true })
    document.addEventListener('keydown', interaction, { ...options, capture: true })
    document.addEventListener('click', settingsClick, { ...options, capture: true })
    const observer = new ResizeObserver(schedule)
    observer.observe(root)
    document.addEventListener('focusin', focus, options)
    document.addEventListener('focusout', schedule, options)
    document.addEventListener('visibilitychange', schedule, options)
    document.addEventListener('scrollend', schedule, { ...options, capture: true })
    window.addEventListener('pageshow', resize, options)
    window.addEventListener('popstate', schedule, options)
    document.addEventListener('fullscreenchange', resize, options)
    window.addEventListener('resize', resize, options)
    window.addEventListener('orientationchange', schedule, options)
    window.addEventListener('scroll', schedule, options)
    viewport?.addEventListener('resize', resize, options)
    viewport?.addEventListener('scroll', schedule, options)
    fit()
    return () => {
      syncDrawer.current = undefined
      events.abort()
      observer.disconnect()
      cancelAnimationFrame(frame)
      clearTimeout(settle)
      root.removeAttribute('data-huohuo-short-viewport')
      root.removeAttribute('data-huohuo-zoomed')
      root.style.removeProperty('--hh-dialog-inset')
      root.style.removeProperty('--hh-dialog-width')
      root.style.removeProperty('--hh-dialog-height')
      root.style.removeProperty('--hh-toolbar-top')
    }
  }, [])
  useLayoutEffect(() => syncDrawer.current?.(drawerOpen), [drawerOpen])
}
