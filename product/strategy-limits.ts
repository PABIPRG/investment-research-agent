/** 计划按天输入。侧车执行时再按实际结束日限制为七个自然年。 */
export const MAX_BACKTEST_YEARS = 7
export const MAX_LOOKBACK_DAYS = MAX_BACKTEST_YEARS * 365 + 2

export function lookbackLabel(days: number) {
  return days === MAX_LOOKBACK_DAYS ? `${MAX_BACKTEST_YEARS} 年` : `${days} 天`
}

/** 长窗口回测和模拟重放共用 270 秒取数预算，另留时间写入回执。 */
export const STRATEGY_EXECUTION_TIMEOUT_MS = 290_000
