import { useState, type ReactNode } from 'react'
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

// Fetch these auxiliary pages only on demand. Keep a partially edited selection when collapsed.
function HistoryDisclosure({ label, children }: { label: string; children: ReactNode }) {
  const [visited, setVisited] = useState(false)
  return (
    <details
      className={detail.disclosure}
      onToggle={(e) => {
        if (e.currentTarget.open) setVisited(true)
      }}
    >
      <summary>{label}</summary>
      {visited && children}
    </details>
  )
}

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
      <section
        aria-label={current.execution_mode === 'program_price' ? '检查记录分区' : '研究记录分区'}
      >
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
      <section aria-label="提醒记录分区">
        <HistoryPage
          current={current}
          section="notifications"
          target={model.returnDecision}
          locate={model.locateReturn}
        >
          {(data) => <MandateDecisions current={data} returnDecision={model.returnDecision} />}
        </HistoryPage>
      </section>
    )
  }
  if (section === 'evidence') {
    return (
      <div className={detail.tabStack}>
        <section aria-label="参考资料分区">
          <HistoryPage current={current} section="evidence">
            {(data) => <MandateEvidence current={data} />}
          </HistoryPage>
        </section>
        <HistoryDisclosure label="资料检查记录">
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
        </HistoryDisclosure>
        {!isIndexScope(current.revision.scope) && (
          <HistoryDisclosure label="研究时参考的持仓与自选">
            <HistoryPage current={current} section="facts">
              {(data) => (
                <InvestmentContext current={data} updated={() => model.setRefresh((n) => n + 1)} />
              )}
            </HistoryPage>
          </HistoryDisclosure>
        )}
      </div>
    )
  }
  return null
}
