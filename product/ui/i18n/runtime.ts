import shellZh from './shell-zh.js'
import statusZh from './status-zh.js'
import shellEn from './shell-en.js'
import statusEn from './status-en.js'
import feedbackZh from './feedback-zh.js'
import feedbackEn from './feedback-en.js'
const zh = { ...shellZh, ...statusZh, ...feedbackZh }
const en = { ...shellEn, ...statusEn, ...feedbackEn }

export const uiDictionaries = { zh, en: en satisfies Record<keyof typeof zh, string> }
export type TextKey = keyof typeof zh
export type TextValues = Record<string, string | number>
export type UiText = (key: TextKey, values?: TextValues) => string
export interface UiLocaleRuntime {
  register(namespace: string, locale: string, dictionary: Record<string, string>): () => void
  bind(namespace: string): (key: string, values?: TextValues) => string
  getSnapshot(): { active: string; revision: number }
  subscribe(listener: () => void): () => void
}
const namespace = 'huohuo.ui'
let runtime: UiLocaleRuntime | undefined
/** Language state and persistence stay with DSH; this adapter only contributes copy. */
export function installUiLocale(locale: UiLocaleRuntime) {
  const stopZh = locale.register(namespace, 'zh', uiDictionaries.zh)
  const stopEn = locale.register(namespace, 'en', uiDictionaries.en)
  runtime = locale
  return () => {
    if (runtime === locale) runtime = undefined
    stopEn()
    stopZh()
  }
}
export const text: UiText = (key, values = {}) =>
  runtime
    ? runtime.bind(namespace)(key, values)
    : zh[key].replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? `{${name}}`))
export const localeRevision = () => runtime?.getSnapshot().revision ?? 0
export const subscribeLocale = (listener: () => void) => runtime?.subscribe(listener) ?? (() => {})
export const uiLanguage = () => runtime?.getSnapshot().active ?? 'zh'
