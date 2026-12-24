import { beijingTradeTime } from '../../entities/presentation.js'
import { money, securityName } from '../business-model.js'
import css from '../Form.module.css'
import type { InvestmentDraft } from './editor-model.js'
import type { EditTarget, Preview } from './types.js'
import { fmt, identityLabel, quantityUnit } from './types.js'
export function InvestmentPreview({
  preview,
  target,
  draft,
}: {
  preview: Preview
  target: EditTarget
  draft: InvestmentDraft
}) {
  const code = preview.impact.entry?.ticker || target.trade?.position_ticker || draft.security?.code
  const original = preview.impact.entry?.trade_ticker || target.trade?.ticker
  const clearNotice = preview.impact.local_clear_notice
  const before = preview.before.holdings.find((p) => p.ticker === code),
    after = preview.after.holdings.find((p) => p.ticker === code)
  const watch =
    preview.after.watchlist.find((p) => p.ticker === code) ||
    preview.before.watchlist.find((p) => p.ticker === code)
  const recorded = preview.after.trades.find(
    (t) => t.request_id === preview.impact.entry?.request_id,
  )
  const identity = clearNotice ? before : after || watch || before || recorded
  const market = identityLabel(identity || {})
  return (
    <section aria-label="保存前预览" className={css.form}>
      <div className={css.security}>
        <small>{clearNotice ? '即将清零持仓' : '即将保存'}</small>
        <strong>
          {securityName(
            code || '',
            clearNotice ? before?.name : undefined,
            preview.impact.entry?.name,
            after?.name,
            after?.display_name,
            watch?.name,
            before?.name,
            recorded?.display_name,
            recorded?.name,
          )}
        </strong>
        <span>
          {code}
          {market ? ` · ${market}` : ''}
        </span>
        {original && original !== code && (
          <small>
            成交当时代码 {original}，持仓按现代码 {code} 汇总。
          </small>
        )}
      </div>
      {['trade', 'revision'].includes(target.kind) && (
        <dl className={css.summary}>
          <dt>本次操作</dt>
          <dd>
            {target.kind === 'revision'
              ? draft.revisionOp === 'void'
                ? '撤销成交记录'
                : '更正成交记录'
              : '记录已发生成交'}
          </dd>
          {draft.revisionOp !== 'void' && (
            <>
              <dt>方向 / 数量</dt>
              <dd>
                {draft.side === 'buy' ? '买入' : '卖出'} · {fmt(Number(draft.quantity))}{' '}
                {quantityUnit(draft.security)}
              </dd>
              <dt>价格 / 费用</dt>
              <dd>
                {money(Number(draft.price))} 元/{quantityUnit(draft.security)} ·{' '}
                {money(Number(draft.fees))} 元
              </dd>
              <dt>发生时间</dt>
              <dd>
                {identity?.exchange === 'BSE' && recorded?.traded_at
                  ? beijingTradeTime(recorded.traded_at)
                  : draft.at.replace('T', ' ') + '（本机时区）'}
              </dd>
            </>
          )}
          <dt>持仓处理</dt>
          <dd>{draft.affects ? '同步更新持仓' : '只补记录，不调整持仓'}</dd>
        </dl>
      )}
      {draft.reason && <p>记录原因：{draft.reason}</p>}
      {['watchlist', 'remove'].includes(target.kind) ? (
        <p>{target.kind === 'remove' ? '从自选中移除。' : '加入自选。'}</p>
      ) : (
        <dl className={css.summary}>
          <dt>持仓数量</dt>
          <dd>
            {fmt(before?.quantity ?? 0)} →{' '}
            <strong>
              {fmt(after?.quantity ?? 0)} {quantityUnit(after || before || draft.security)}
            </strong>
          </dd>
          {clearNotice ? (
            <>
              <dt>原单位成本</dt>
              <dd>{before?.cost_price == null ? '未知' : money(before.cost_price) + ' 元'}</dd>
              <dt>持仓确认时间</dt>
              <dd>{beijingTradeTime(new Date(draft.at).toISOString())}</dd>
            </>
          ) : (
            <>
              <dt>单位成本</dt>
              <dd>
                {money(before?.cost_price)} → <strong>{money(after?.cost_price)} 元</strong>
              </dd>
            </>
          )}
        </dl>
      )}
      {clearNotice && <p>{clearNotice}</p>}

      {!!preview.impact.position_risk_impact?.length && (
        <section aria-label="持仓风险委托影响">
          <strong>
            {draft.security?.exchange === 'BSE' ? '价格提醒范围' : '已确认风险约定的联动'}
          </strong>
          {preview.impact.position_risk_impact.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
        </section>
      )}
      {preview.impact.gaps?.map((gap, i) => (
        <p role="status" className={css.error} key={i}>
          {gap.detail}
        </p>
      ))}
    </section>
  )
}
