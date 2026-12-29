import { useLayoutEffect, type RefObject } from 'react'
/** One fixed canvas follows the existing chat anchor; only transforms animate the reminder. */
export function useActorPosition(
  ref: RefObject<HTMLDivElement>,
  options: { reminder: boolean; corner: boolean; chat: boolean; state: string; ready: string },
) {
  useLayoutEffect(() => {
    const actor = ref.current
    if (!actor) return
    let frame = 0,
      root: HTMLElement | null = null
    let lastTransform = ''
    const turn = () => actor.dispatchEvent(new Event('huohuo-companion-travel'))
    const set = (x: number, y: number, height: number, clipTop = 0) => {
      const clip = clipTop > 0 ? `inset(${Math.ceil((clipTop / height) * 100)}% 0px 0px)` : ''
      if (actor.style.clipPath !== clip) actor.style.clipPath = clip
      const transform = `translate3d(${Math.round(x * 2) / 2}px,${Math.round(y * 2) / 2}px,0) scale(${height / 280})`
      if (lastTransform !== transform) {
        lastTransform = transform
        actor.style.transform = transform
      }
      if (actor.style.visibility !== 'visible') actor.style.visibility = 'visible'
    }
    const update = () => {
      frame = 0
      const conversation = document.querySelector<HTMLElement>('[data-huohuo-conversation]')
      if (root !== conversation) {
        root?.removeEventListener('huohuo-companion-travel', turn)
        root = conversation
        root?.addEventListener('huohuo-companion-travel', turn)
      }
      const anchor = conversation?.querySelector<HTMLElement>('[data-huohuo-companion]')
      if (anchor && anchor.dataset.companionModel !== options.ready)
        anchor.dataset.companionModel = options.ready
      if (options.reminder && actor.style.opacity !== '1') actor.style.opacity = '1'
      // The welcome mark and the accompanying text form one heading, even during a reminder.
      const atWelcome = options.chat && anchor && conversation?.dataset.arrival === 'true'
      if (options.reminder && options.corner && !atWelcome) {
        const card = document.querySelector<HTMLElement>('[data-huohuo-reminder]')
        if (!card) return
        const rect = card.getBoundingClientRect()
        const body = conversation?.querySelector('[data-huohuo-chat-body]')
        const top = Math.max(8, (body?.getBoundingClientRect().top ?? 0) + 4)
        // Preserve the header and favour the facts on a short screen.
        const anchorY = card.dataset.reminderLevel === 'opportunity' ? 0.86 : 0.81
        const height = Math.min(189, innerHeight * 0.28, (rect.top - top) / anchorY)
        if (height < 48) {
          if (actor.style.visibility !== 'hidden') actor.style.visibility = 'hidden'
          return
        }
        set(rect.right - (height * 240) / 280 - 12, rect.top - height * anchorY, height)
        return
      }
      if (options.chat && anchor && getComputedStyle(anchor).visibility !== 'hidden') {
        const opacity = getComputedStyle(anchor).opacity
        if (!options.reminder && actor.style.opacity !== opacity) actor.style.opacity = opacity
        const rect = anchor.getBoundingClientRect()
        // The canvas lives outside the chat scroller. Don't let a scrolled-away
        // welcome mark float over the notice or navigation while typing.
        const body = atWelcome && !options.reminder && anchor.closest('[data-huohuo-chat-body]')
        const clip = body && body.scrollTop > 0 ? body.getBoundingClientRect().top - rect.top : 0
        if (clip >= rect.height) {
          if (actor.style.visibility !== 'hidden') actor.style.visibility = 'hidden'
          return
        }
        if (rect.height > 0) {
          set(
            rect.left + rect.width / 2 - (rect.height * 240) / 280 / 2,
            rect.top,
            rect.height,
            clip,
          )
          if (anchor.getAnimations().some((a) => a.playState === 'running'))
            frame = requestAnimationFrame(update)
          return
        }
      }
      if (!options.reminder && actor.style.visibility !== 'hidden')
        actor.style.visibility = 'hidden'
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    const observer = new MutationObserver(schedule)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'data-arrival',
        'data-intro',
        'data-question',
        'data-companion-positioned',
        'data-companion-travel',
        'data-history-transition',
        'data-welcome-transition',
        'style',
      ],
    })
    const resize = new ResizeObserver(schedule)
    resize.observe(document.documentElement)
    const card = document.querySelector<HTMLElement>('[data-huohuo-reminder]')
    if (card) resize.observe(card)
    document.addEventListener('scroll', schedule, true)
    window.addEventListener('resize', schedule)
    update()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      resize.disconnect()
      root?.removeEventListener('huohuo-companion-travel', turn)
      document.removeEventListener('scroll', schedule, true)
      window.removeEventListener('resize', schedule)
    }
  }, [ref, options.reminder, options.corner, options.chat, options.state, options.ready])
}
