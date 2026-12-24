import { useEffect, type RefObject } from 'react'
import { labelFileMention } from './FileMentions.js'
import {
  deliverableTitleVariants,
  isDeliverableImageMisrender,
  isDeliverableNonImageTarget,
  isLiteralFileCardsPlaceholder,
} from './prose-guard.js'

const ARTIFACT_ATTR = 'huohuoDeliverableArtifact'

function markHidden(element: HTMLElement) {
  if (element.dataset[ARTIFACT_ATTR] !== 'hidden') {
    element.dataset[ARTIFACT_ATTR] = 'hidden'
  }
}

function hideInlineOrSoleParagraph(target: HTMLElement) {
  const paragraph = target.closest('p')
  if (
    paragraph &&
    (paragraph.textContent ?? '').trim() === (target.textContent ?? '').trim() &&
    paragraph.querySelectorAll('img, a, button').length <= 1
  ) {
    markHidden(paragraph)
    return
  }
  markHidden(target)
}

export function sanitizeDeliverableProse(container: ParentNode) {
  const scopes = container.querySelectorAll<HTMLElement>('[data-chat-turn]')
  const roots = scopes.length ? Array.from(scopes) : [container as HTMLElement]
  for (const scope of roots) {
    for (const button of scope.querySelectorAll<HTMLButtonElement>(
      'code > button[title*=".huohuo-deliverables"],code > button[aria-label*=".huohuo-deliverables"]',
    )) {
      labelFileMention(button)
    }
    const variants = Array.from(
      scope.querySelectorAll<HTMLElement>('[data-presented-file]'),
    ).flatMap((card) => deliverableTitleVariants(card.innerText || card.textContent || ''))
    for (const paragraph of scope.querySelectorAll<HTMLElement>('p')) {
      if (isLiteralFileCardsPlaceholder(paragraph.textContent ?? '')) {
        markHidden(paragraph)
      }
    }
    for (const img of scope.querySelectorAll<HTMLImageElement>('img')) {
      const src = img.getAttribute('src') ?? ''
      const alt = (img.getAttribute('alt') ?? '').trim().toLowerCase()
      if (
        isDeliverableNonImageTarget(src) ||
        (variants.length > 0 && alt !== '' && variants.includes(alt))
      ) {
        const wrapper = img.closest<HTMLElement>('button') ?? img
        hideInlineOrSoleParagraph(wrapper)
      }
    }
    for (const span of scope.querySelectorAll<HTMLElement>('span[class*="imageAlt"]')) {
      if (isDeliverableImageMisrender(span.textContent ?? '', variants)) {
        hideInlineOrSoleParagraph(span)
      }
    }
  }
}

/** 隐藏模型偶发输出的空 file_cards 标签及把表格/JSON 成果误写为图片产生的破图提示。 */
export function useDeliverableProseGuard(
  root: RefObject<HTMLElement | null>,
  sessionId: string | undefined,
) {
  useEffect(() => {
    const el = root.current
    if (!el) return
    const run = () => sanitizeDeliverableProse(el)
    const observer = new MutationObserver(run)
    observer.observe(el, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['title', 'aria-label'],
    })
    run()
    return () => observer.disconnect()
  }, [root, sessionId])
}
