import { localTime, type EditTarget, type Security } from './types.js'
import { securityName } from '../business-model.js'
import { selectionRestriction } from './search-model.js'
export type InvestmentDraft = {
  security?: Security
  quantity: string
  price: string
  fees: string
  side: string
  at: string
  reason: string
  affects: boolean
  revisionOp: 'amend' | 'void'
}
// Number('') and a value below the floating-point range also produce zero.
const explicitZero = (value: string) => /^(?:0+(?:\.0*)?|\.0+)(?:e[+-]?\d+)?$/i.test(value)
export function isLocalClear(target: EditTarget, quantity: string) {
  return target.kind === 'holding' && target.position?.exchange === 'BSE' && explicitZero(quantity)
}

export function initialDraft(target: EditTarget): InvestmentDraft {
  const row = target.trade || target.position || target.watch
  return {
    security: row
      ? {
          ...row,
          code: row.ticker,
          name: securityName(row.ticker, row.display_name, row.name, target.securityName),
        }
      : undefined,
    quantity: String(
      target.trade?.quantity ??
        (target.kind === 'holding' ? target.position?.quantity : undefined) ??
        '',
    ),
    price: String(
      target.trade?.price ??
        (target.kind === 'holding' ? target.position?.cost_price : undefined) ??
        '',
    ),
    fees: String(target.trade?.fees ?? 0),
    side: target.trade?.side || 'buy',
    at: localTime(target.trade?.traded_at),
    reason: '',
    affects: target.trade?.affects_holdings ?? true,
    revisionOp: 'amend',
  }
}
export function previewCommand(target: EditTarget, d: InvestmentDraft, requestId: string) {
  if (!d.security) throw Error('请先搜索并选择证券。')
  const clear = isLocalClear(target, d.quantity)
  if (target.kind !== 'revision' && target.kind !== 'remove' && !clear) {
    const reason = selectionRestriction(d.security, target.kind)
    if (reason) throw Error(reason)
  }
  const ticker = d.security.code,
    name = d.security.name
  const security =
    d.security.instrument_key && d.security.entity_id && d.security.identity_version
      ? {
          security: {
            entity_id: d.security.entity_id,
            instrument_key: d.security.instrument_key,
            identity_version: d.security.identity_version,
          },
        }
      : {}
  if (target.kind === 'remove')
    return {
      command: 'watchlist',
      payload: { ticker, name, ...security, reason: target.watch?.reason || '', remove: true },
    }
  if (target.kind === 'watchlist')
    return {
      command: 'watchlist',
      payload: { ticker, name, ...security, reason: d.reason, remove: false },
    }
  const at = new Date(d.at)
  if (!Number.isFinite(at.getTime())) throw Error('请选择有效的记录时间。')
  if (target.kind === 'holding') {
    const quantity = Number(d.quantity)
    if (!Number.isFinite(quantity) || quantity < 0 || (quantity === 0 && !explicitZero(d.quantity)))
      throw Error('请填写有效的持仓数量。')
    if (d.security.exchange === 'BSE' && !quantity && !clear)
      throw Error('只有已有持仓可以清零。请在持仓列表中选择「校正」。')
    const position = target.position
    if (
      clear &&
      (!position ||
        position.identity_status !== 'verified' ||
        !(position.quantity > 0) ||
        !position.entity_id ||
        !position.identity_version ||
        !position.instrument_key ||
        position.ticker !== ticker ||
        position.entity_id !== d.security.entity_id ||
        position.instrument_key !== d.security.instrument_key ||
        position.identity_version !== d.security.identity_version)
    )
      throw Error('请刷新列表，重新核对要清零的持仓。')
    return {
      command: 'holding',
      payload: {
        ticker,
        name: clear
          ? position?.name?.trim() ||
            (position?.name_source === 'recorded' && position.display_name) ||
            ticker
          : name,
        ...security,
        quantity,
        cost_price: clear || d.price === '' ? null : Number(d.price),
        effective_at: at.toISOString(),
        reason: d.reason,
      },
    }
  }
  const trade = {
    side: d.side,
    quantity: Number(d.quantity),
    price: Number(d.price),
    fees: Number(d.fees),
    traded_at: at.toISOString(),
  }
  if (target.kind === 'trade')
    return {
      command: 'trade',
      payload: {
        request_id: requestId,
        ticker,
        ...security,
        ...(name !== '名称待补充' ? { name } : {}),
        ...trade,
        affects_holdings: d.affects,
      },
    }
  return {
    command: 'revision',
    payload: {
      revision_id: requestId,
      trade_request_id: target.trade!.request_id,
      operation: d.revisionOp,
      ...(d.revisionOp === 'amend' ? trade : {}),
      affects_holdings: d.affects,
      reason: d.reason,
    },
  }
}
