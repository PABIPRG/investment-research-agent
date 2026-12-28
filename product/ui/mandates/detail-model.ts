import { arrivalStatus, canRetryBaseline } from '../shell/arrival-model.js'
import type { FailureHandling, MandateView } from './model.js'
import { intradayProgress } from './triggers.js'
import { isIndexScope } from '../../index-alert.js'
export type RecoveryCommand = {
  action: NonNullable<FailureHandling['recovery_action']>
  mandate_id: string
  expected_revision: number
  expected_generation: number
  execution_id: string
}

export function recoveryCommand(item: MandateView): RecoveryCommand | undefined {
  const failure = item.failure_handling
  if (
    item.mandate.status !== 'tracking' ||
    item.monitoring?.status ||
    !failure?.recovery_action ||
    failure.recovering ||
    !failure.execution_id ||
    failure.mandate_id !== item.mandate.mandate_id ||
    failure.mandate_revision !== item.mandate.current_revision ||
    failure.generation !== item.generation
  )
    return undefined
  return {
    action: failure.recovery_action,
    mandate_id: failure.mandate_id,
    expected_revision: failure.mandate_revision,
    expected_generation: failure.generation,
    execution_id: failure.execution_id,
  }
}

export function sameRecovery(item: MandateView, confirmed: RecoveryCommand): boolean {
  const latest = recoveryCommand(item)
  return (
    latest !== undefined &&
    latest.action === confirmed.action &&
    latest.mandate_id === confirmed.mandate_id &&
    latest.expected_revision === confirmed.expected_revision &&
    latest.expected_generation === confirmed.expected_generation &&
    latest.execution_id === confirmed.execution_id
  )
}

export function detailScope(item: MandateView) {
  const { operation, period } = item.revision.scope
  if (isIndexScope(item.revision.scope)) return '盘中指数点位'
  if (operation === 'market_brief')
    return period === 'pre' ? '盘前资料' : period === 'post' ? '盘后资料' : '盘前 / 盘后资料'
  return (
    (
      {
        market_quote: '价格与行情',
        quote_snapshot: '证券报价',
        market_technical: '日线技术指标',
        news: '公司新闻',
        announcements: '公司公告',
        financial_summary: '财务摘要',
        company_profile: '公司资料',
      } as Record<string, string>
    )[operation] || '已保存的研究范围'
  )
}
export function detailProgress(item: MandateView) {
  const executions = item.executions.filter(
    (e) => e.mandate_revision === item.mandate.current_revision,
  )
  const latest = executions[0],
    previous = !latest ? item.executions[0] : undefined
  const labels: Record<string, [string, string]> = {
    queued: ['正在等待处理', '任务已保存，后台尚未开始处理。'],
    running: ['正在处理这次委托', '本次结果尚未生成，完成后可查看内容与依据。'],
    succeeded: ['最近一次已完成', '结果已保存，可在研究记录中查看内容与依据。'],
    failed: ['最近一次未完成', '本次执行没有完成，已保存的记录与资料仍保留。'],
    interrupted: ['最近一次已中断', '本次执行已中断，可查看完整记录。'],
    cancelled: ['最近一次已撤销', '本次执行已撤销。'],
  }
  const [baseTitle, baseDetail] = latest
    ? labels[latest.status] || ['本次执行状态待核对', '请查看研究记录中的正式状态。']
    : [
        '当前约定还没有执行记录',
        previous
          ? '可在历史记录中查看旧约定的执行。'
          : '有执行记录后，这里会显示最近一次处理情况。',
      ]
  const matches = latest
    ? (item.results || []).filter(
        (r) => !r.stale && r.structured_result.execution_id === latest.execution_id,
      )
    : []
  const priceDecision =
    matches.length === 1 ? item.decisions?.find((d) => d.job_id === matches[0].job_id) : undefined
  const priceLabels: Record<string, [string, string]> = isIndexScope(item.revision.scope)
    ? {
        met: ['上次核对已达到提醒点位', '是否送达请查看提醒记录。持续满足时不重复提醒。'],
        unmet: ['上次核对尚未达到提醒点位', '该次指数点位未满足条件，后续仍按约检查。'],
        unknown: ['上次点位暂不能核实', '等待下一份有效的指数行情。'],
      }
    : {
        met: ['上次核对已达到提醒价', '程序已按该次来源报价核对条件，是否送达请查看提醒记录。'],
        unmet: ['上次核对尚未到价', '该次有效报价未满足条件，后续仍按约检查。'],
        unknown: ['上次价格条件尚不能判断', '该次资料不足或无法核验，不当作已经满足或尚未到价。'],
      }
  const price =
    latest?.status === 'succeeded' && item.execution_mode === 'program_price' && priceDecision
      ? priceLabels[priceDecision.condition_result]
      : undefined
  const waiting = item.monitoring?.status
  const monitoring = waiting ? undefined : intradayProgress(item)
  const [title, detail] =
    waiting && (!latest || ['queued', 'running'].includes(latest.status))
      ? ['尚未开始取数', item.monitoring.detail]
      : monitoring
        ? [monitoring.title, monitoring.detail]
        : price || [baseTitle, baseDetail]
  return {
    risk: item.position_risk && !monitoring ? arrivalStatus(item) : undefined,
    monitoring,
    hasPriceResult: !!price,
    latest,
    previous,
    title,
    detail,
    retryBaseline: waiting
      ? false
      : item.retryable_execution === undefined
        ? canRetryBaseline({ ...item, executions })
        : item.retryable_execution &&
          item.requires_comparison_baseline !== false &&
          !item.baseline &&
          item.mandate.status === 'tracking',
  }
}
/** Keep a deep-linked record visible without unfolding every preceding record. */
export function recordWindow<T>(
  rows: T[],
  limit: number,
  key: (row: T) => string,
  target?: string,
) {
  const visible = rows.slice(0, limit),
    linked = target ? rows.find((row) => key(row) === target) : undefined
  return linked && !visible.some((row) => key(row) === target) ? [linked, ...visible] : visible
}
