import { adjustmentExplanation } from './strategy-adjustment.js'
import { hasTwoParents } from './strategy-preview.js'
import { type Edit } from './model.js'
import { Fragment } from 'react'
import form from '../Form.module.css'
import local from './StrategyConfirmation.module.css'
import details from './StrategyDetails.module.css'

export function confirmationLabel(edit: Edit, startsSimulation = false) {
  if (edit.action === 'shadow' && startsSimulation) return '确认并开始模拟'
  if (edit.action === 'apply' && edit.adjustments?.length === 1) {
    const label = adjustmentExplanation(edit.adjustments[0]).label
    return '确认' + label
  }
  if (edit.action === 'retire' && edit.strategy?.status === 'candidate') return '确认停止验证'
  if (edit.action === 'schedule' && edit.payload?.enabled === false) return '确认关闭后台验证'
  return (
    (
      {
        apply: '确认调整',
        evolve: '开始评估',
        shadow: '确认更新',
        retire: '确认停止跟踪',
        delete: '确认删除策略',
        backtest: '开始回测',
        signal_policy: '保存跟踪设置',
      } as Record<string, string>
    )[edit.action] ?? '确认执行'
  )
}

function description(edit: Edit, payload: any) {
  const strategy = edit.strategy
  switch (edit.action) {
    case 'apply':
      if (!edit.adjustments?.length) return
      return (
        <>
          {edit.adjustments.map((a, i) => {
            const { label, impact, why } = adjustmentExplanation(a)
            const name = edit.strategies?.find(
              (s) => s.id === (a.parent ?? a.parents?.[0] ?? a.sid),
            )?.name
            const second = edit.strategies?.find(
              (s) => s.id === (a.parent_b ?? a.parents?.[1]),
            )?.name
            return (
              <div key={i}>
                <strong>
                  {name && !hasTwoParents(a) && name + ' · '}
                  {label}
                </strong>
                {hasTwoParents(a) && name && second && (
                  <p>
                    买卖规则来自「{name}」，跟踪范围来自「{second}」。
                  </p>
                )}
                <p>{why}</p>
                <p>{impact}</p>
                {a.symbols?.length ? (
                  <p>
                    跟踪对象 ·{' '}
                    {a.symbols
                      .map(
                        (code) =>
                          [...(strategy ? [strategy] : []), ...(edit.strategies ?? [])]
                            .flatMap((s) => s.securities)
                            .find((s) => s.code === code)?.name ?? code,
                      )
                      .join('、')}
                  </p>
                ) : null}
              </div>
            )
          })}
          <p>选「先不调整」会保留现在的状态，你仍可以在建议有效时回来确认。</p>
        </>
      )
    case 'evolve': {
      if (!strategy)
        return (
          <p>一起评估当前跟踪的策略，并比较它们的模拟表现。评估只会提出建议，由你决定是否采纳。</p>
        )
      const policy = strategy.execution_policy
      const auto = policy?.evolution_notifications && policy?.auto_apply_evolution
      return (
        <>
          <p>根据这条策略的模拟收益和交易记录，判断是否需要调整。</p>
          {auto ? (
            <strong className={local.autoApplyNotice}>
              已开启自动调整。评估后，符合条件的调整会直接生效，包括停止跟踪或生成新策略。
            </strong>
          ) : (
            <p>如果有调整建议，你可以看完再决定是否采纳。</p>
          )}
        </>
      )
    }
    case 'shadow':
      return null
    case 'retire':
      return <p>这条策略将移到「已停止」，不再继续验证。以前的回测结果和模拟记录都能查看。</p>
    case 'delete':
      return (
        <p>
          将从当前策略列表移除这条策略，停止后台跟踪，并清理模拟持仓、买卖信号和进化记录。系统会保留删除前的备份。
        </p>
      )
    case 'backtest': {
      const costs = strategy?.kind === 'composable' ? strategy.rule?.execution : payload.costs
      return (
        <>
          <p>
            用 {payload.start_date} 至 {payload.end_date} 的行情回测，单独用最后约 30%
            的行情检验策略。
          </p>
          <p>
            {costs
              ? `每次买卖计佣金 ${costs.commission_bps} 基点、滑点 ${costs.slippage_bps} 基点，卖出另计税费 ${costs.sell_tax_bps} 基点。`
              : strategy?.kind === 'composable'
                ? '费用按保存的组合规则计算。'
                : '这条策略按原规则回测，不扣除交易费用。'}
          </p>
          <p>
            {strategy?.status === 'retired'
              ? '重新回测不会恢复跟踪。'
              : strategy?.universe && !strategy.universe.future_shadow
                ? '这份历史名单仅用于回测。'
                : strategy?.auto_shadow
                  ? '按约定来源达标且后台影子计划开启时，自动建立首次模拟起点。'
                  : '开始新一段模拟前还需确认起点。'}
            回测只模拟买卖，不会下单。
          </p>
        </>
      )
    }
    case 'signal_policy':
      return (
        <>
          <p>
            模拟持仓{payload.paper_trade ? '会自动更新' : '暂停自动更新'}，
            {payload.signal_notifications
              ? '发生模拟买卖时会按现有设置提醒你。'
              : '不提醒模拟买卖。'}
          </p>
          <p>
            {payload.evolution_notifications ? '策略调整只在火火里提醒。' : '不发送策略调整提醒。'}
            {payload.auto_apply_evolution
              ? '调整会自动生效，包括停止跟踪或生成新策略。'
              : '采纳新的调整建议前会先请你确认。'}
          </p>
          <p>这些设置不会改动真实持仓，也不会下单。</p>
        </>
      )
  }
}

export function StrategyConfirmation({
  edit,
  preview,
}: {
  edit: Edit
  preview: {
    summary: string
    proposed: any
    source_summary?: string
    review?: [string, string][]
    source_plan?: {
      after_binding?: string
      ready?: boolean
      grants?: unknown[]
      reason?: string
      bindings?: unknown[]
    }
  }
}) {
  const body =
    edit.action === 'create' && preview.review ? (
      <>
        <strong>{preview.proposed.name}</strong>
        <dl className={form.summary}>
          {preview.review.map(([key, value]) => (
            <Fragment key={key}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </Fragment>
          ))}
        </dl>
        <p>仅用于研究模拟，不下单，也不修改真实持仓。</p>
      </>
    ) : (
      description(edit, preview.proposed)
    )
  if (!body) return <>{preview.summary}</>
  return (
    <>
      {edit.strategy && (
        <strong>
          {edit.strategy.name} · 版本 {edit.strategy.revision}
        </strong>
      )}
      {body}
      {preview.source_summary && <p>{preview.source_summary}</p>}
      {edit.action === 'create' && preview.source_plan && (
        <p>
          {preview.source_plan.ready
            ? preview.source_plan.grants?.length
              ? '保存时可一并确认推荐资料源。扩大的使用范围会持续留在对应连接上，其他任务也会按此检查。也可以只保存策略。'
              : '确认保存时会一并确认推荐资料源。'
            : '当前没有可确认的推荐来源。保存后策略会保留，但不会开始自动跟踪。'}
          {preview.source_plan.after_binding}
        </p>
      )}
      <details>
        <summary>查看完整操作说明</summary>
        <p className={details.policyNote}>{preview.summary}</p>
      </details>
    </>
  )
}
