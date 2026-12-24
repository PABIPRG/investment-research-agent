import { isIndexScope } from '../../index-alert.js'
import { sourceName } from '../shared/evidence-display.js'
import { time } from '../model.js'
import { HistoryPage } from './HistoryPage.js'
import { InvestmentContext } from '../InvestmentContext.js'
import { MandateDecisions } from './MandateDecisions.js'
import { ResearchHistory } from './ResearchHistory.js'
import { MandateEvidence } from './MandateEvidence.js'
import type { MandateController } from './useMandates.js'
import detail from './Detail.module.css'

export function MandateDetailSections({
  section,
  model,
}: {
  section: string
  model: MandateController
}) {
  const current = model.current!
  if (section === 'research') {
    return (
      <section className={detail.sectionCard} aria-label="研究记录分区">
        <div className={detail.sectionHead}>
          <h3>每次研究的结果与依据</h3>
          <span className={detail.metaPill}>第 {current.mandate.current_revision} 版约定</span>
        </div>
        <HistoryPage
          current={current}
          section="research"
          target={model.returnExecution}
          locate={model.locateReturn}
        >
          {(data) => <ResearchHistory current={data} returnExecution={model.returnExecution} />}
        </HistoryPage>
      </section>
    )
  }
  if (section === 'notifications') {
    return (
      <div className={detail.tabStack}>
        <section className={detail.sectionCard} aria-label="提醒记录分区">
          <div className={detail.sectionHead}>
            <h3>本次变化与提醒结果</h3>
            <span className={detail.metaPill}>第 {current.mandate.current_revision} 版约定</span>
          </div>
          <HistoryPage
            current={current}
            section="notifications"
            target={model.returnDecision}
            locate={model.locateReturn}
          >
            {(data) => <MandateDecisions current={data} returnDecision={model.returnDecision} />}
          </HistoryPage>
        </section>
        <details className={detail.disclosureCard}>
          <summary>资料检查记录</summary>
          <div className={detail.disclosureBody}>
            <HistoryPage current={current} section="sources">
              {({ sources }) => {
                if (!Array.isArray(sources))
                  return <p className={detail.note}>暂时无法核对资料检查记录。</p>
                if (!sources.length) return <p className={detail.note}>还没有资料检查记录。</p>
                return (
                  <ul>
                    {sources.map((row) => (
                      <li key={row.event_id}>
                        {sourceName(row.source)} · {time(row.observed_at)}
                      </li>
                    ))}
                  </ul>
                )
              }}
            </HistoryPage>
          </div>
        </details>
      </div>
    )
  }
  if (section === 'evidence') {
    return (
      <div className={detail.tabStack}>
        <section className={detail.sectionCard} aria-label="参考资料分区">
          <div className={detail.sectionHead}>
            <h3>留存的参考资料</h3>
            <span className={detail.metaPill}>
              当前第 {current.mandate.current_revision} 版 · 历史保留各自版本
            </span>
          </div>
          <HistoryPage current={current} section="evidence">
            {(data) => <MandateEvidence current={data} />}
          </HistoryPage>
        </section>
        {!isIndexScope(current.revision.scope) && (
          <details className={detail.disclosureCard}>
            <summary>研究时参考的持仓与自选</summary>
            <div className={detail.disclosureBody}>
              <HistoryPage current={current} section="facts">
                {(data) => (
                  <InvestmentContext
                    current={data}
                    updated={() => model.setRefresh((n) => n + 1)}
                  />
                )}
              </HistoryPage>
            </div>
          </details>
        )}
      </div>
    )
  }
  return null
}
