import { InfoTip } from '../shared/InfoTip.js'
import { InvestmentSection } from './InvestmentSection.js'
import ui from './Sections.module.css'
import type { Facts } from './types.js'
const percent = (n: number) => `${Math.round(n * 100)}%`
export function RiskPolicyView({ facts }: { facts: Facts }) {
  const p = facts.risk_policy
  if (!p) return null
  const inferred = (
    { conservative: '保守型', balanced: '稳健型', aggressive: '进取型' } as Record<string, string>
  )[p.inferred_profile]
  const guardrailText =
    p.guardrail.buy_risk_score_max !== undefined
      ? `买入建议风险分超过 ${p.guardrail.buy_risk_score_max} 时降级为持有`
      : `卖出建议风险分低于 ${p.guardrail.sell_risk_score_min} 时按弱信号处理`
  return (
    <InvestmentSection
      title="研究预算与建议校准"
      titleTip="这些上限仅用于约束研究建议，不代表当前持仓已达标。"
      actions={
        <span className={ui.headerMeta}>
          问卷推断：{inferred} · 当前生效：{p.label}
        </span>
      }
    >
      <dl className={ui.metrics}>
        <div>
          <dt className={ui.metricLabel}>
            <span>单股权重上限</span>
            <InfoTip
              text="研究建议中允许单只证券占组合的最高比例，用于控制单一标的过度集中风险。"
              label="单股权重上限说明"
              align="start"
              placement="top"
            />
          </dt>
          <dd>{percent(p.risk_budget.single_stock_weight_max)}</dd>
        </div>
        <div>
          <dt className={ui.metricLabel}>
            <span>集中度 HHI 上限</span>
            <InfoTip
              text="赫芬达尔-赫希曼指数（各持仓权重平方和，0～1），数值越低代表越分散，单只满仓为 1.0。"
              label="集中度 HHI 上限说明"
              align="center"
              placement="top"
            />
          </dt>
          <dd>{p.risk_budget.hhi_max}</dd>
        </div>
        <div>
          <dt className={ui.metricLabel}>
            <span>组合年化波动预算</span>
            <InfoTip
              text="研究评估中组合可接受的年化价格波动幅度上限，用于约束整体回撤与起伏。"
              label="组合年化波动预算说明"
              align="center"
              placement="top"
            />
          </dt>
          <dd>{percent(p.risk_budget.portfolio_vol_max)}</dd>
        </div>
        <div>
          <dt className={ui.metricLabel}>
            <span>Beta 预算</span>
            <InfoTip
              text="组合相对大盘的波动敏感度上限；1.0 表示与大盘同步，高于 1.0 表示弹性更大。"
              label="Beta 预算说明"
              align="end"
              placement="top"
            />
          </dt>
          <dd>{p.risk_budget.beta_max}</dd>
        </div>
      </dl>
      <div className={ui.calibrationRow}>
        <span className={ui.calibrationLabel}>建议校准</span>
        <span className={ui.calibrationText}>{guardrailText}</span>
        <InfoTip
          text="缺少可比的风险评分时不做调整；未评估出风险不等于低风险。"
          label="建议校准说明"
          align="start"
          placement="top"
        />
      </div>
    </InvestmentSection>
  )
}
