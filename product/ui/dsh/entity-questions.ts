import { parseEntityQuestionId } from '../../entities/presentation.js'
import { entityTypeMarkData } from '../entities/mark.js'
export interface EntityQuestion {
  id: string
  options?: readonly { label: string }[]
}
interface PendingEntityQuestion {
  key: string
  questions: readonly EntityQuestion[]
}

export function questionEntityTypes(question: EntityQuestion): Map<string, string> {
  const meta = parseEntityQuestionId(question.id),
    options = question.options ?? []
  if (!meta || options.length !== meta.types.length + 1) return new Map()
  if (new Set(options.map((o) => o.label)).size !== options.length) return new Map()
  return new Map(meta.types.map((code, i) => [options[i].label, code]))
}

/** Only persisted questions from before typed IDs use this compatibility path. */
export function legacyEntityQuestionType(label: string): string | undefined {
  const parts = label.split(' · ')
  const types: Record<string, string> = {
    股票: 'ENTITY_01_01',
    上市公司: 'ENTITY_02_01',
    基金: 'ENTITY_01_02',
    指数: 'ENTITY_01_03',
    研究对象: 'unknown',
  }
  return types[parts[0]] ?? types[parts[1]]
}

export function decorateEntityQuestions(root: HTMLElement, pending?: unknown) {
  const request = pending as Partial<PendingEntityQuestion> | undefined
  for (const card of root.querySelectorAll<HTMLElement>('[data-question-key]')) {
    const sameRequest = typeof request?.key === 'string' && card.dataset.questionKey === request.key
    const title = card.querySelector('section')?.getAttribute('aria-labelledby')
    const question =
      sameRequest && Array.isArray(request.questions)
        ? request.questions.find((_, i) => title === `question-${request.key}-${i}`)
        : undefined
    const typed = question && parseEntityQuestionId(question.id)
    const types = typed ? questionEntityTypes(question) : new Map<string, string>()
    const legacy =
      !typed && card.querySelector('.Mbwy4a_eyebrow')?.textContent?.trim() === '确认对象'
    for (const option of card.querySelectorAll<HTMLElement>(
      'button[role="radio"], button[role="checkbox"]',
    )) {
      const label = option.getAttribute('aria-label') ?? ''
      const code = typed ? types.get(label) : legacy ? legacyEntityQuestionType(label) : undefined
      if (code) {
        const type = entityTypeMarkData(code)
        option.dataset.huohuoEntityType = code
        option.dataset.huohuoEntityFamily = type.family
        option.style.setProperty('--hh-entity-icon', type.mask)
      } else clearEntityQuestionType(option)
    }
  }
}

export function clearEntityQuestionType(option: HTMLElement) {
  delete option.dataset.huohuoEntityType
  delete option.dataset.huohuoEntityFamily
  option.style.removeProperty('--hh-entity-icon')
}
