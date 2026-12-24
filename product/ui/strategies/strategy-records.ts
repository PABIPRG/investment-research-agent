import { paramLabels, ruleLabel, type Strategy } from './model.js'
export function strategyStopFact(strategy: Strategy): 'eliminated' | 'manual' | undefined {
  if (strategy.evolve?.state === 'retired') return 'eliminated'
  if (strategy.status === 'retired') return 'manual'
  return undefined
}
export function backtestRecordState(strategy: Strategy) {
  const forwardOnly = !!strategy.universe && !strategy.universe.historical_backtest
  if (forwardOnly)
    return {
      completed: false,
      hasReport: false,
      label: '仅模拟跟踪',
      missing: '当前名单从确定之后开始跟踪，不能用于历史回测。',
    }
  const hasReport = !!strategy.backtest?.out_of_sample
  const completed =
    hasReport ||
    !!strategy.backtest?.ran_at ||
    strategy.status === 'active' ||
    ['passed', 'not_passed'].includes(strategy.verification_status)
  const conclusion = backtestConclusion(strategy.verification_status)
  return {
    hasReport,
    completed,
    label: completed ? conclusion : strategy.status === 'candidate' ? '待回测' : '没有找到回测结论',
    missing: completed
      ? strategy.verification_status in conclusions
        ? '这次回测只留下了结论，无法查看当时的交易和收益明细。'
        : '这次回测缺少详细报告，也没有可核对的结论。'
      : strategy.status === 'candidate'
        ? '尚未完成回测，可从「更多操作」运行回测。'
        : '没有找到回测明细，可以查看下方的近期操作记录。',
  }
}

export function strategyRuleSummary(strategy: Strategy) {
  if (strategy.rule_description) return strategy.rule_description
  const params = Object.entries(strategy.params)
    .map(([key, value]) =>
      key === 'n' ? `观察 ${value} 天` : `${paramLabels[key] ?? key} ${value}`,
    )
    .join('，')
  return [ruleLabel(strategy), params].filter(Boolean).join(' · ')
}
const conclusions: Record<string, string> = {
  passed: '后段表现达标',
  not_passed: '后段表现未达标',
  insufficient: '交易样本不足',
}
export function backtestConclusion(status?: string) {
  return (status && conclusions[status]) || '暂时无法判断是否达标'
}
export function backtestExplanation(report: any) {
  const detail = report?.out_of_sample
  const status = report?.verification_status
  if (status === 'insufficient' || /成交不足/.test(report?.reason ?? '')) {
    const n = detail?.n_evaluated
    return Number.isFinite(n)
      ? `后段只有 ${n} 笔模拟交易，还不足以判断规则是否达标。`
      : '后段的模拟交易太少，还不足以判断规则是否达标。'
  }
  if (status === 'not_passed' || report?.thresholds_pass === false) {
    const checks = [
      detail?.win_rate_pct != null && detail.win_rate_pct < 50 && '胜率低于 50%',
      detail?.avg_simulated_return_pct != null &&
        detail.avg_simulated_return_pct <= 0 &&
        '平均每笔交易没有盈利',
      detail?.portfolio?.portfolio_return_pct != null &&
        detail.portfolio.portfolio_return_pct <= 0 &&
        '组合总收益没有超过 0%',
    ].filter(Boolean)
    if (checks.length) return '后段' + checks.join('，') + '。'
  }
  return ''
}

/** Explain only built-in rules. A plugin can have different entry and exit rules. */
export function ruleExplanation(strategy: Strategy) {
  if (strategy.plugin_ref) return ''
  const { n, fast, slow, oversold, k, vol_mult } = strategy.params
  if (strategy.asset_pool) {
    const pool = strategy.asset_pool
    return `每隔 ${pool.rebalance_days} 个共同交易日，从符合规则的证券中选出近 ${pool.ranking_days} 个交易日涨幅排名靠前的，最多选 ${pool.top_n} 只，平均分配模拟资金。`
  }
  const subject = strategy.securities.length === 1 ? strategy.securities[0].name : '每只证券'
  switch (strategy.kind) {
    case 'composable':
      return strategy.rule_description ?? ''
    case 'momentum':
      return n ? `比较${subject}当天和 ${n} 个交易日前的收盘价。当天更高就模拟持有，否则空仓。` : ''
    case 'ma_cross':
      return fast && slow ? `${fast} 日均线高于 ${slow} 日均线时模拟持有，否则空仓。` : ''
    case 'rsi_reversal':
      return n && oversold != null
        ? `看最近 ${n} 个交易日的相对强弱指标（RSI）。低于 ${oversold} 时模拟持有，否则空仓。`
        : ''
    case 'breakout':
    case 'volume_breakout': {
      if (!n || (strategy.kind === 'volume_breakout' && !vol_mult)) return ''
      const volume =
        strategy.kind === 'volume_breakout'
          ? `，且成交量超过这段时间平均成交量的 ${vol_mult} 倍`
          : ''
      return `收盘价高于前 ${n} 个交易日的最高价${volume}时模拟买入，跌破前 ${n} 个交易日的最低价时模拟卖出。其他时候保持原仓位。`
    }
    case 'bollinger':
      return n && k
        ? `收盘价跌到布林带下轨以下时模拟买入，回到 ${n} 日均线以上时模拟卖出。下轨为均线减去 ${k} 倍的标准差。`
        : ''
    default:
      return ''
  }
}
