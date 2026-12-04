import { useText } from '../i18n/useText.js'
import { AskMandate } from '../references/AskMandate.js'
import { detailProgress } from '../mandates/detail-model.js'
import { ExpandableText } from '../shared/ExpandableText.js'
import { mandateName } from '../business-model.js'
import type { ChatRuntime } from '../dsh-face.js'
import type { MandateView } from '../mandates/model.js'
import { arrivalItem } from './arrival-model.js'
import css from './Arrival.module.css'
import type { Actions } from './types.js'
export function Arrival({
  select,
  input,
  inputActions,
  items,
  error,
}: {
  select: Actions['select']
  input: { draft: string } | undefined
  inputActions: ChatRuntime['inputActions']
  items: MandateView[]
  error: boolean
}) {
  const t = useText()
  const current = arrivalItem(items, t)
  const latest = current && detailProgress(current.item).latest
  const failed = latest && ['failed', 'interrupted'].includes(latest.status)
  const visit = () => {
    if (!current) return
    sessionStorage.setItem(
      'huohuo-return',
      JSON.stringify({ mandate: current.item.mandate.mandate_id }),
    )
    select('huohuo-research')
  }
  return (
    <div className={css.arrival} data-huohuo-arrival>
      <div className={css.task} role="region" aria-label={t('home.summary')} tabIndex={0}>
        <ExpandableText
          text={
            current ? t('home.current', { name: mandateName(current.item) }) : t('home.tagline')
          }
          label={t('home.object')}
          lines={1}
          tone="muted"
        />
        <h2 title={error ? t('home.error') : current?.state.title}>
          {error ? t('home.error') : current?.state.title || t('home.title')}
        </h2>
        <p>{error ? t('home.errorDetail') : current?.state.detail || t('home.detail')}</p>
        {current && !error ? (
          <>
            {failed && (
              <AskMandate
                mandate={current.item.mandate.mandate_id}
                execution={latest.execution_id}
              />
            )}
            <button data-variant={failed ? undefined : 'primary'} onClick={visit}>
              {failed ? t('home.records') : current.state.action} →
            </button>
            <div className={css.goal}>
              <ExpandableText
                text={current.item.revision.goal}
                label={t('home.goal')}
                tone="muted"
              />
            </div>
          </>
        ) : (
          <div className={css.quick}>
            {[t('home.quickResearch'), t('home.quickHoldings')].map((text) => (
              <button
                key={text}
                disabled={!input || !!input.draft}
                onClick={() => {
                  inputActions.setDraft(text)
                  inputActions.submit()
                }}
              >
                {text}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
