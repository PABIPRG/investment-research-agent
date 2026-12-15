import controls from '../shared/Controls.module.css'
import { StatusTag } from '../shared/StatusTag.js'
import { useSnapshot } from '../shared/useSnapshot.js'
import { ReadStatus } from '../shared/ReadStatus.js'
import { ReadFeedback } from '../shared/ReadFeedback.js'
import { InfoTip } from '../shared/InfoTip.js'
import { useState } from 'react'
import { request, errorText } from '../shared/api.js'
import { InvestmentSection as FieldGroup } from './InvestmentSection.js'
import ui from './Sections.module.css'
import cards from './RiskCards.module.css'
import { PersonalizationConfirm } from '../personalization/PersonalizationConfirm.js'
import type { PersonalPreview } from '../personalization/model.js'
import { date, fmt } from './types.js'
type Report = {
  profile_is_explicit: boolean
  learning_enabled: boolean
  notice: string
  portfolio: {
    holdings_status: string
    profile_label: string
    note: string
    risk_budget: { single_stock_weight_max: number; hhi_max: number; portfolio_vol_max: number }
    summary: {
      n_positions: number | null
      equal_weight: number | null
      hhi: number | null
      shadow_max_drawdown: number | null
      shadow_annualized_vol: number | null
      data_note?: string
    }
  }
  alerts: {
    degraded: boolean
    items: {
      id: string
      source: string
      severity: string
      title: string
      detail: string
      ts: string
      mandate_id?: string
      feedback: { current?: string }
    }[]
  }
}
const percent = (n: number | null) => (n === null ? '未知' : `${fmt(n * 100)}%`)
const sources: Record<string, string> = {
  portfolio: '组合',
  shadow: '影子验证',
  event: '事件',
  profile: '画像预算',
  position_plan: '持仓目标',
}
const budgetSources = new Set(['portfolio', 'profile'])
const learningOff = '本机学习暂停中，反馈按钮暂不可用；可在「为我关注」启用反馈与偏好复盘。'
export function PortfolioRiskPanel({
  version,
  visit,
  openRisk,
  refreshKey = 0,
}: {
  version: number
  refreshKey?: number
  visit?: (mid: string) => void
  openRisk?: () => void
}) {
  const [error, setError] = useState(''),
    [generation, setGeneration] = useState(0)
  const [preview, setPreview] = useState<PersonalPreview>(),
    [busy, setBusy] = useState(false)
  const refresh = () => setGeneration((n) => n + 1)
  const snapshot = useSnapshot<Report>(
    `portfolio-risk:${version}:${generation}:${refreshKey}`,
    (signal) => request('personalization', { operation: 'risk' }, signal),
    { paused: busy || !!preview },
  )
  const data = snapshot.data
  const feedback = async (id: string, sentiment: string) => {
    setBusy(true)
    setError('')
    try {
      setPreview(
        await request('personalization', {
          operation: 'preview',
          action: 'feedback',
          card_id: id,
          sentiment,
        }),
      )
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <FieldGroup
        title="组合风险与画像预算"
        actions={
          <button disabled={snapshot.loading || snapshot.refreshing} onClick={refresh}>
            刷新风险记录
          </button>
        }
      >
        {error && <p role="alert">{error}</p>}
        <ReadStatus loading={snapshot.loading} hasData={!!data} label="正在加载组合风险…" compact />
        <ReadFeedback
          error={snapshot.error}
          failure={snapshot.failure}
          subject="组合风险"
          hasData={!!data}
          at={snapshot.at}
          retry={snapshot.refresh}
          retrying={snapshot.loading || snapshot.refreshing}
        />
        {data && (
          <>
            {!data.profile_is_explicit && (
              <div className={ui.notice}>
                <p>
                  你还没填写风险偏好。下方先按默认稳健标准试算，仅供参考，不代表你的实际承受能力。
                </p>
                {openRisk && (
                  <button type="button" onClick={openRisk}>
                    去填写风险偏好
                  </button>
                )}
              </div>
            )}
            <dl className={ui.metrics}>
              <div>
                <dt>{data.profile_is_explicit ? '当前风险画像' : '默认参考画像'}</dt>
                <dd>{data.portfolio.profile_label}</dd>
              </div>
              <div>
                <dt>单仓预算</dt>
                <dd>{percent(data.portfolio.risk_budget.single_stock_weight_max)}</dd>
              </div>
              <div>
                <dt>HHI 上限</dt>
                <dd>{data.portfolio.risk_budget.hhi_max}</dd>
              </div>
              <div>
                <dt>波动预算</dt>
                <dd>{percent(data.portfolio.risk_budget.portfolio_vol_max)}</dd>
              </div>
            </dl>
            {data.portfolio.holdings_status === 'not_recorded' ? (
              <p className={ui.muted}>
                尚未记录持仓，无法据此判断是否空仓或风险达标。
                {data.portfolio.summary.data_note ? ` ${data.portfolio.summary.data_note}` : ''}
              </p>
            ) : (
              <>
                <dl className={ui.metrics}>
                  <div>
                    <dt>本地持仓数量</dt>
                    <dd>{fmt(data.portfolio.summary.n_positions)}</dd>
                  </div>
                  <div>
                    <dt>等权单仓占比</dt>
                    <dd>{percent(data.portfolio.summary.equal_weight)}</dd>
                  </div>
                  <div>
                    <dt>等权集中度 HHI</dt>
                    <dd>{fmt(data.portfolio.summary.hhi)}</dd>
                  </div>
                  <div>
                    <dt>影子回撤 / 年化波动</dt>
                    <dd>
                      {percent(data.portfolio.summary.shadow_max_drawdown)} /{' '}
                      {percent(data.portfolio.summary.shadow_annualized_vol)}
                    </dd>
                  </div>
                </dl>
                {data.portfolio.summary.data_note && (
                  <p className={ui.muted}>{data.portfolio.summary.data_note}</p>
                )}
              </>
            )}
            <details className={ui.disclosure}>
              <summary>计算口径与数据范围</summary>
              <div>
                <p>{data.portfolio.note}</p>
              </div>
            </details>
          </>
        )}
      </FieldGroup>
      {data && (
        <FieldGroup
          title="风险提醒"
          titleTip={
            data.alerts.degraded ? '基于已保存的历史记录整理，不保证实时或覆盖全市场。' : undefined
          }
          titleExtra={
            data.alerts.items.length > 0 ? (
              <span className={ui.countTag}>{data.alerts.items.length} 条</span>
            ) : undefined
          }
          actions={
            !data.learning_enabled ? (
              <span className={cards.learningPill}>
                <span>本机学习暂停中</span>
                <InfoTip text={learningOff} label="本机学习状态说明" align="end" />
              </span>
            ) : undefined
          }
        >
          {!data.alerts.items.length ? (
            <p className={ui.empty}>暂无风险提醒。</p>
          ) : (
            <div className={cards.alertGrid}>
              {data.alerts.items.map((item) => {
                const sample = !data.profile_is_explicit && budgetSources.has(item.source)
                const tone = sample
                  ? 'muted'
                  : item.severity === '高'
                    ? 'danger'
                    : item.severity === '中'
                      ? 'warn'
                      : 'muted'
                return (
                  <article key={item.id} className={cards.alertCard}>
                    <div className={cards.alertMeta}>
                      <div className={cards.alertBadges}>
                        <StatusTag tone={tone}>
                          {sample ? '参考试算' : `${item.severity}风险`}
                        </StatusTag>
                        <span className={cards.alertSource}>
                          {sources[item.source] || item.source}
                        </span>
                      </div>
                      <time className={cards.alertTime}>
                        {Number.isNaN(new Date(item.ts).getTime()) ? '时间未知' : date(item.ts)}
                      </time>
                    </div>
                    <h4 className={cards.alertTitle}>{item.title}</h4>
                    {item.source === 'position_plan' ? (
                      <details className={cards.alertDetails}>
                        <summary>查看触发依据</summary>
                        <p>{item.detail}</p>
                      </details>
                    ) : (
                      <p className={cards.alertDetail}>{item.detail}</p>
                    )}
                    <div className={cards.alertActions}>
                      <button
                        className={controls.toggle}
                        disabled={busy || !data.learning_enabled}
                        title={data.learning_enabled ? undefined : learningOff}
                        aria-pressed={item.feedback?.current === 'useful'}
                        onClick={() => void feedback(item.id, 'useful')}
                      >
                        值得关注
                      </button>
                      <button
                        className={controls.toggle}
                        disabled={busy || !data.learning_enabled}
                        title={data.learning_enabled ? undefined : learningOff}
                        aria-pressed={item.feedback?.current === 'useless'}
                        onClick={() => void feedback(item.id, 'useless')}
                      >
                        减少此类
                      </button>
                      {item.feedback?.current && (
                        <button disabled={busy} onClick={() => void feedback(item.id, 'neutral')}>
                          撤销反馈
                        </button>
                      )}
                      {item.mandate_id && visit && (
                        <button onClick={() => visit(item.mandate_id!)}>查看联系与证据</button>
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </FieldGroup>
      )}
      {preview && (
        <PersonalizationConfirm
          preview={preview}
          close={() => setPreview(undefined)}
          saved={() => {
            setPreview(undefined)
            refresh()
          }}
        />
      )}
    </>
  )
}
