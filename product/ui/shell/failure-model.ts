import { text, type UiText } from '../i18n/runtime.js'
export function failureCopy(code?: string, t: UiText = text) {
  if (code === 'MISSING_CREDENTIAL')
    return {
      title: t('failure.noStart'),
      detail: t('failure.noCredential'),
      configure: true,
    }
  if (code === 'INTERRUPTED' || code === 'ACCOUNT_SIGNED_OUT')
    return {
      title: t('failure.stopped'),
      detail: code === 'ACCOUNT_SIGNED_OUT' ? t('failure.signedOut') : t('failure.kept'),
      configure: false,
    }
  return {
    title: t('failure.incomplete'),
    detail: t('failure.retry'),
    configure: false,
  }
}

/** Match DSH's closed-Turn disclosure boundary; other terminal reasons stay expandable. */
export function canFoldProcess(foldable: boolean, reason?: string): boolean {
  return foldable && !['aborted', 'interrupted', 'error'].includes(reason || '')
}
