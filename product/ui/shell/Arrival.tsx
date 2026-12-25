import { useText } from '../i18n/useText.js'
import { useState } from 'react'
import { AgreementPanel } from '../data-sources/AgreementPanel.js'
import { AskMandate } from '../references/AskMandate.js'
import { detailProgress } from '../mandates/detail-model.js'
import { ExpandableText } from '../shared/ExpandableText.js'
import { mandateName } from '../business-model.js'
import type { ChatRuntime } from '../dsh-face.js'
import {
  IconSearchOutlineRegular,
  IconDataOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { arrivalItem } from './arrival-model.js'
import css from './Arrival.module.css'
import type { Actions } from './types.js'
export function Arrival({
  select,
  current,
  error,
  refresh,
}: {
  select: Actions['select']
  current: ReturnType<typeof arrivalItem> | undefined
  error: boolean
  refresh: () => void
}) {
  const t = useText()
  const [sources, setSources] = useState<string>()
  const target = current?.state.sourceTarget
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
      <div className={css.mark} aria-hidden="true" data-huohuo-welcome-mark />
      <div className={css.task} role="region" aria-label={t('home.summary')}>
        {current && !error && (
          <ExpandableText
            text={t('home.current', { name: mandateName(current.item) })}
            label={t('home.object')}
            lines={1}
            tone="muted"
          />
        )}
        <h2 title={error ? t('home.error') : current?.state.title}>
          {error ? t('home.error') : current?.state.title || t('home.title')}
        </h2>
        {(error || current) && <p>{error ? t('home.errorDetail') : current?.state.detail}</p>}
        {error && <button onClick={refresh}>{t('common.retry')}</button>}
        {current && !error && (
          <>
            {failed && !target && (
              <AskMandate
                mandate={current.item.mandate.mandate_id}
                execution={latest.execution_id}
              />
            )}
            {target ? (
              <div className={css.actions}>
                <button data-variant="primary" onClick={() => setSources(target)}>
                  {current.state.action}
                </button>
                <button onClick={visit}>{t('arrival.viewMandate')} →</button>
              </div>
            ) : (
              <button data-variant={failed ? undefined : 'primary'} onClick={visit}>
                {failed ? t('home.records') : current.state.action} →
              </button>
            )}
            <div className={css.goal}>
              <ExpandableText
                text={current.item.revision.goal}
                label={t('home.goal')}
                tone="muted"
              />
            </div>
          </>
        )}
      </div>
      {sources && (
        <AgreementPanel target={sources} close={() => setSources(undefined)} saved={refresh} />
      )}
    </div>
  )
}
export function QuickQuestions({
  input,
  inputActions,
}: {
  input: { draft: string } | undefined
  inputActions: ChatRuntime['inputActions']
}) {
  const t = useText()
  return (
    <div className={css.quick} data-huohuo-quick>
      {[t('home.quickResearch'), t('home.quickHoldings')].map((text, index) => (
        <button
          key={text}
          disabled={!input || !!input.draft}
          onClick={() => {
            inputActions.setDraft(text)
            inputActions.submit()
          }}
        >
          {index === 0 ? (
            <IconSearchOutlineRegular size={16} />
          ) : (
            <IconDataOutlineRegular size={16} />
          )}
          {text}
        </button>
      ))}
    </div>
  )
}
