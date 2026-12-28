import { memo, useState } from 'react'
import {
  Button,
  IconChevronRightOutlineRegular,
  IconChecklistOutlineRegular,
  IconClockOutlineRegular,
  IconGaugeOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { mandateName } from '../business-model.js'
import { AgreementPanel } from '../data-sources/AgreementPanel.js'
import { EntityTypeMark } from '../entities/EntityTypeMark.js'
import { serializeEntityContext } from '../selection/context-extract.js'
import page from '../shared/Page.module.css'
import { mandateCode } from './model.js'
import { MandateStatus } from './MandateStatus.js'
import type { MandateController } from './useMandates.js'
import css from './Cards.module.css'

export function MandateCards({ model }: { model: MandateController }) {
  const { list, filter, error, setSelected } = model
  const [source, setSource] = useState<string>()
  const { rows, matched } = list
  const searching = !!model.query.trim()
  return (
    <>
      {!error && !rows.length && (
        <p className={css.empty} role="status">
          {searching
            ? matched
              ? '有 ' + matched + ' 项匹配，但不在当前筛选范围内。'
              : '没有找到相关委托。'
            : filter === 'needs_action' && model.trigger === 'all'
              ? '目前没有需要你处理的委托。'
              : '没有符合筛选的委托。'}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (searching && !matched) return model.setQuery('')
              model.setFilter('all')
              model.setTrigger('all')
            }}
          >
            {searching ? (matched ? '清除筛选' : '清空搜索') : '查看全部'}
          </Button>
        </p>
      )}
      <ul className={css.list} aria-label="委托列表">
        {rows.map((row) => (
          <MandateCard
            key={row.item.mandate.mandate_id}
            row={row}
            setSelected={setSelected}
            setSource={setSource}
            disabled={!!error || model.loading || model.busy}
          />
        ))}
      </ul>
      {source && (
        <AgreementPanel
          key={source}
          target={source}
          close={() => setSource(undefined)}
          saved={() => model.setRefresh((n) => n + 1)}
        />
      )}
    </>
  )
}

type CardProps = {
  row: MandateController['list']['rows'][number]
  setSelected: (id: string) => void
  setSource: (key: string) => void
  disabled: boolean
}

// Only the selected summary changes when a detail read completes. A new search may also change its match text.
const MandateCard = memo(
  function MandateCard({
    row: { item, situation, rank, terms, reason },
    setSelected,
    setSource,
    disabled,
  }: CardProps) {
    const { mandate, revision } = item
    const name = mandateName(item),
      code = mandateCode(item)
    const type = revision.basis?.entity_confirmation?.entity_type_code
    const Icon = terms.schedule
      ? IconClockOutlineRegular
      : item.execution_mode === 'program_price'
        ? IconGaugeOutlineRegular
        : IconChecklistOutlineRegular
    const sourceKey = item.source_agreement?.key
    const action = sourceKey && situation.sourceAction
    return (
      <li
        className={css.row}
        data-huohuo-context={serializeEntityContext({
          kind: 'mandate',
          id: mandate.mandate_id,
          name,
          revision: mandate.current_revision,
          status: mandate.status,
          code,
        })}
      >
        <button
          type="button"
          className={css.open}
          aria-haspopup="dialog"
          onClick={() => setSelected(mandate.mandate_id)}
        >
          <span className={css.subject}>
            <span className={css.identity}>
              {!type && (
                <span className={css.icon} aria-hidden="true">
                  <Icon size={16} />
                </span>
              )}
              <strong>{type ? <EntityTypeMark code={type}>{name}</EntityTypeMark> : name}</strong>
              {code && code !== name && <small>{code}</small>}
              <span className={css.topic}>· {terms.topic}</span>
            </span>
            <span className={css.preview} title={terms.preview}>
              {terms.preview}
            </span>
            {reason && (
              <span className={css.preview} title={reason}>
                {reason}
              </span>
            )}
          </span>
          <span className={css.state} data-action={rank === 0 || undefined}>
            {['paused', 'ended', 'pending_requirements'].includes(mandate.status) ? (
              <MandateStatus state={mandate.status} />
            ) : (
              <span>{situation.short || situation.title}</span>
            )}
            {!action && <IconChevronRightOutlineRegular size={14} />}
          </span>
          <span className={page.srOnly}>详情</span>
        </button>
        {sourceKey && action && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={css.source}
            disabled={disabled}
            aria-haspopup="dialog"
            onClick={() => setSource(sourceKey)}
          >
            {action}
          </Button>
        )}
      </li>
    )
  },
  (a, b) =>
    a.row.item === b.row.item &&
    a.row.reason === b.row.reason &&
    a.disabled === b.disabled &&
    a.setSelected === b.setSelected &&
    a.setSource === b.setSource,
)
