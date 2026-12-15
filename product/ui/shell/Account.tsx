import { useText } from '../i18n/useText.js'
import { ReadFeedback } from '../shared/ReadFeedback.js'
import { ValueSkeleton } from '../shared/ValueSkeleton.js'
import { accountAmount, accountNote, shortQuoteTime } from '../investment/account-model.js'
import { EyeToggle } from '../investment/EyeToggle.js'
import { useAccount } from '../investment/useAccount.js'
import { MASK, useHideAmount } from '../investment/useHideAmount.js'
import css from './Account.module.css'
import type { Actions } from './types.js'
export function Account({ select }: Pick<Actions, 'select'>) {
  const t = useText()
  const { account, error, failure, loading, refreshing, refresh } = useAccount()
  const [hidden] = useHideAmount()
  const amount = (key: 'market_value' | 'daily_pnl' | 'holding_cost') =>
    hidden ? (
      MASK
    ) : loading && !account ? (
      <ValueSkeleton width="64px" label={t('account.loadingAmount')} />
    ) : error || !account ? (
      '—'
    ) : (
      accountAmount(account[key], false, error)
    )
  const noteText = !account
    ? accountNote(account, error)
    : account.holdings_status === 'not_recorded' ||
        (account.market_value.status === 'ok' &&
          account.market_value.value != null &&
          account.holding_cost.value != null &&
          account.daily_pnl.status === 'ok' &&
          account.daily_pnl.value != null)
      ? ''
      : accountNote(account, error)
  const hasSources = !!account?.sources.length
  return (
    <section
      data-huohuo-account
      data-empty={!error && account?.holdings_status === 'not_recorded'}
      className={css.account}
      aria-label={t('account.title')}
    >
      <div className={css.accountTitle}>
        <span className={css.titleGroup}>
          <strong>{t('account.title')}</strong>
          <EyeToggle className={css.eyeBtn} />
        </span>
        <button
          className={css.refreshBtn}
          onClick={refresh}
          disabled={loading || refreshing}
          aria-label={t('account.refreshLabel')}
        >
          {t('account.refresh')}
        </button>
        <small>
          {!error && account?.holdings_status === 'not_recorded' ? t('account.empty') : ''}
        </small>
      </div>
      <div className={css.accountMetric}>
        <small title={account?.market_value.reason}>{t('account.market')}</small>
        <b>{amount('market_value')}</b>
      </div>
      <div className={css.accountMetric}>
        <small title={account?.daily_pnl.reason}>{t('account.pnl')}</small>
        <b>{amount('daily_pnl')}</b>
      </div>
      <div className={css.accountMetric}>
        <small title={account?.holding_cost.reason}>{t('account.cost')}</small>
        <b>{amount('holding_cost')}</b>
      </div>
      {!error && (noteText || hasSources) && (
        <small className={css.note} title={account?.scope_note}>
          {noteText}
          {hasSources && (
            <span>
              {noteText ? ' · ' : ''}
              {Array.from(
                new Set(
                  account.sources.map(
                    (s) =>
                      ({ eastmoney: '东方财富', sina: '新浪' })[s.source as 'eastmoney' | 'sina'] ||
                      s.source,
                  ),
                ),
              ).join('/')}{' '}
              {shortQuoteTime(account.sources.map((s) => s.as_of).sort()[0])}
            </span>
          )}
        </small>
      )}
      {error && (
        <div className={css.note}>
          <ReadFeedback
            error={error}
            failure={failure}
            subject={t('account.summary')}
            retry={refresh}
            retrying={loading || refreshing}
          />
        </div>
      )}
      <div className={css.accountLink}>
        <button onClick={() => select('huohuo-investment')}>
          {loading && !account
            ? t('account.loadingHoldings')
            : t('account.counts', {
                holdings: error || !account ? '—' : account.holdings_count,
                watchlist: error || !account ? '—' : account.watchlist_count,
              })}
        </button>
      </div>
    </section>
  )
}
