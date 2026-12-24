import { useState } from 'react'
import { evidenceTitle } from '../shared/evidence-display.js'
import { EvidenceCard } from '../shared/EvidenceCard.js'
import { ShowMore } from '../shared/ShowMore.js'
import css from '../Query.module.css'
import type { MandateView } from './model.js'
// inline：已位于外层展开区内时直接平铺资料卡（卡片自带标题），避免“展开中再展开、底色套底色”。
export function MandateEvidence({ current, inline }: { current: MandateView; inline?: boolean }) {
  const [limit, setLimit] = useState(5)
  return (
    <section aria-label="留存资料">
      {!current.evidence.length && <p className={css.note}>尚无留存资料。</p>}
      {current.evidence.slice(0, limit).map((row) =>
        inline ? (
          <EvidenceCard key={row.evidence_id} row={row} />
        ) : (
          <details className={css.readMore} key={row.evidence_id}>
            <summary>{evidenceTitle(row)}</summary>
            <div className={css.readBody}>
              <EvidenceCard row={row} />
            </div>
          </details>
        ),
      )}
      {limit < current.evidence.length && (
        <ShowMore
          label="查看更多参考资料"
          onMore={() => setLimit((n) => n + 5)}
          remaining={current.evidence.length - limit}
        />
      )}
    </section>
  )
}
