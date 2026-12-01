import { ReadStatus } from '../shared/ReadStatus.js'
import { useSnapshot } from '../shared/useSnapshot.js'
import { ReadFeedback } from '../shared/ReadFeedback.js'
import business from '../Business.module.css'
import panel from '../shared/Panel.module.css'
import { recordedName } from '../business-model.js'
import { useEffect, useState } from 'react'
import { request } from '../shared/api.js'
import { InvestmentSection as FieldGroup } from './InvestmentSection.js'
import { RiskPlanEditor } from './RiskPlanEditor.js'
import { PortfolioRiskPanel } from './PortfolioRiskPanel.js'
import { riskStatus, targetNames, type RiskEdit, type TargetKind } from './position-risk-model.js'
import { fmt, type Facts } from './types.js'
import ui from './Sections.module.css'
export function PositionRiskPlans({
  facts,
  visit,
  openRisk,
  refreshKey = 0,
}: {
  facts: Facts
  refreshKey?: number
  visit?: (mid: string) => void
  openRisk?: () => void
}) {
  const [edit, setEdit] = useState<RiskEdit>()
  const snapshot = useSnapshot<Facts>(
    `position-risk:${facts.version}:${refreshKey}`,
    (signal) => request('investment', undefined, signal),
    { paused: !!edit, pollMs: () => 15000 },
  )
  useEffect(() => {
    if (snapshot.data && snapshot.data.version > facts.version)
      window.dispatchEvent(new Event('huohuo-investment-changed'))
  }, [snapshot.data?.version, facts.version])
  const view =
    snapshot.data?.version === facts.version ? snapshot.data.position_risk : facts.position_risk
  if (snapshot.failure?.kind === 'access' || !view)
    return (
      <ReadFeedback
        error={snapshot.error || '当前后端未提供持仓风险计划'}
        failure={snapshot.failure}
        subject="持仓风险计划"
        retry={snapshot.refresh}
        retrying={snapshot.loading || snapshot.refreshing}
      />
    )
  return (
    <section aria-label="持仓风险计划" className={ui.stack}>
      <ReadStatus
        loading={snapshot.loading}
        hasData={!!view}
        label="正在加载持仓风险计划…"
        compact
      />
      <ReadFeedback
        error={snapshot.error}
        failure={snapshot.failure}
        subject="持仓风险计划"
        hasData={!!view}
        at={snapshot.at}
        retry={snapshot.refresh}
        retrying={snapshot.loading || snapshot.refreshing}
      />
      <FieldGroup
        title="持仓止盈止损"
        actions={
          <button data-variant="primary" onClick={() => setEdit({ operation: 'global' })}>
            {view.config.global ? '调整全局止盈止损' : '设置全局止盈止损'}
          </button>
        }
      >
        <div className={panel.statusLine}>
          <span>全局配置</span>
          <span
            className={panel.badge}
            data-tone={
              !view.config.global
                ? 'muted'
                : view.global_status === 'active'
                  ? 'active'
                  : view.global_status === 'paused'
                    ? 'muted'
                    : 'warn'
            }
          >
            {view.config.global ? riskStatus[view.global_status] || view.global_status : '尚未配置'}
          </span>
          <span className={ui.muted}>可在委托中回查触发依据与提醒记录。</span>
        </div>
        {!view.plans.length && (
          <p>当前没有已记录持仓。可先设置全局约定，在后续明确录入持仓后应用。</p>
        )}
        <details className={ui.disclosure}>
          <summary>查看持仓目标规则</summary>
          <div>
            <p>{view.notice}</p>
          </div>
        </details>
      </FieldGroup>
      {view.plans.map((plan) => (
        <FieldGroup
          key={plan.ticker}
          title={`${recordedName(facts, plan.ticker)}（${plan.ticker}）`}
          hint={`${plan.source === 'override' ? '使用单仓覆盖' : '继承全局'} · ${riskStatus[plan.status] || plan.status}`}
        >
          {plan.basis_changed && (
            <p role="status">
              持仓成本已有变动，原目标价保持不变；如需按新成本重新计算，请点击重新开启。
            </p>
          )}
          {plan.errors?.map((message, i) => (
            <p role="status" key={i}>
              {message}
            </p>
          ))}
          <div className={ui.targets}>
            {(['take_profit', 'stop_loss'] as TargetKind[]).map((kind) => {
              const target = plan.targets[kind]
              return (
                <div key={kind}>
                  <strong>{targetNames[kind]}</strong>
                  {target ? (
                    <>
                      <p className={ui.targetValue}>{fmt(target.resolved_price)} 元</p>
                      <div className={panel.statusLine}>
                        <span
                          className={panel.badge}
                          data-tone={
                            target.status === 'active'
                              ? 'active'
                              : ['paused', 'ended', 'inactive'].includes(target.status)
                                ? 'muted'
                                : 'warn'
                          }
                        >
                          {riskStatus[target.status] || target.status}
                        </span>
                        <span className={ui.muted}>基准成本 {fmt(target.basis_cost)} 元</span>
                      </div>
                      <details>
                        <summary>查看生效信息</summary>
                        <p>当前为第 {target.generation} 版目标；重新开启后，旧目标将失效。</p>
                      </details>
                      <div className={business.tools}>
                        <button
                          onClick={() => setEdit({ operation: 'rearm', ticker: plan.ticker, kind })}
                          disabled={plan.status !== 'active'}
                        >
                          重新开启{targetNames[kind]}
                        </button>
                        {visit && (
                          <button onClick={() => visit(target.mandate_id)}>查看对应委托</button>
                        )}
                      </div>
                    </>
                  ) : (
                    <p>尚未激活此目标。</p>
                  )}
                </div>
              )
            })}
          </div>
          <div className={business.tools}>
            <button onClick={() => setEdit({ operation: 'override', ticker: plan.ticker })}>
              设置单仓覆盖
            </button>
            {plan.source === 'override' && (
              <button
                onClick={() => setEdit({ operation: 'remove_override', ticker: plan.ticker })}
              >
                删除覆盖，继承全局
              </button>
            )}
          </div>
        </FieldGroup>
      ))}
      <PortfolioRiskPanel
        version={facts.version}
        visit={visit}
        openRisk={openRisk}
        refreshKey={refreshKey}
      />
      {edit && (
        <RiskPlanEditor
          view={view}
          edit={edit}
          name={edit.ticker ? recordedName(facts, edit.ticker) : undefined}
          close={() => setEdit(undefined)}
        />
      )}
    </section>
  )
}
