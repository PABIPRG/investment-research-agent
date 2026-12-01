import { ReadFeedback } from '../shared/ReadFeedback.js'
import { ValueSkeleton } from '../shared/ValueSkeleton.js'
import { accountAmount, accountNote } from '../investment/account-model.js'
import { EyeToggle } from '../investment/EyeToggle.js'
import { useAccount } from '../investment/useAccount.js'
import { MASK, useHideAmount } from '../investment/useHideAmount.js'
import css from './Account.module.css'
import type { Actions } from './types.js'
export function Account({ select }: Pick<Actions, 'select'>) {
  const { account, error, failure, loading, refreshing, refresh } = useAccount()
  const [hidden] = useHideAmount()
  const amount = (key: 'market_value' | 'daily_pnl' | 'holding_cost') =>
    hidden ? (
      MASK
    ) : loading && !account ? (
      <ValueSkeleton width="64px" label="正在加载金额" />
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
    <section className={css.account} aria-label="我的账户">
      <div className={css.accountTitle}>
        <span className={css.titleGroup}>
          <strong>我的账户</strong>
          <EyeToggle className={css.eyeBtn} />
        </span>
        <button
          className={css.refreshBtn}
          onClick={refresh}
          disabled={loading || refreshing}
          aria-label="刷新账户行情"
        >
          刷新
        </button>
        <small>{!error && account?.holdings_status === 'not_recorded' ? '尚未添加持仓' : ''}</small>
      </div>
      <div className={css.accountMetric}>
        <small title={account?.market_value.reason}>持仓市值 / 元</small>
        <b>{amount('market_value')}</b>
      </div>
      <div className={css.accountMetric}>
        <small title={account?.daily_pnl.reason}>今日盈亏 / 元</small>
        <b>{amount('daily_pnl')}</b>
      </div>
      <div className={css.accountMetric}>
        <small title={account?.holding_cost.reason}>持仓成本 / 元</small>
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
              ).join(' / ')}{' '}
              报价时间{' '}
              {new Date(account.sources.map((s) => s.as_of).sort()[0]).toLocaleString('zh-CN')}
            </span>
          )}
        </small>
      )}
      {error && (
        <div className={css.note}>
          <ReadFeedback
            error={error}
            failure={failure}
            subject="账户摘要"
            retry={refresh}
            retrying={loading || refreshing}
          />
        </div>
      )}
      <div className={css.accountLink}>
        <button onClick={() => select('huohuo-investment')}>
          {loading && !account
            ? '正在加载持仓与自选…'
            : `${error || !account ? '—' : account.holdings_count} 只持仓 · ${error || !account ? '—' : account.watchlist_count} 只自选 →`}
        </button>
      </div>
    </section>
  )
}
