import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useLayoutEffect, useRef, useState } from 'react'
import {
  capabilityLabels,
  markets,
  targetLabel,
  upstreamLabels,
  type Coverage,
  type Scope,
} from './model.js'
import { hasSetting, toggleTargets, type ScopeSelection } from './scope-editor.js'
import css from './Scope.module.css'

type Props = ScopeSelection & {
  coverage: Coverage[]
  draft: Scope
  pending: Set<string>
  busy: boolean
  select: (next: ScopeSelection) => void
}

export function ScopeList({ coverage, draft, pending, busy, target, batch, select }: Props) {
  const list = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  const groups = Object.entries(markets).filter(([code]) => coverage.some((t) => t.market === code))
  const multiple = batch !== undefined
  useLayoutEffect(() => {
    const node = list.current
    if (!node || groups.length < 2) return
    const measure = () => setOverflow(node.scrollHeight > node.clientHeight + 1)
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    for (const child of node.children) observer.observe(child)
    measure()
    return () => observer.disconnect()
  }, [multiple, groups.length])
  function jump(code: string) {
    const node = list.current
    const group = node?.querySelector<HTMLElement>('[data-market="' + code + '"]')
    if (!node || !group) return
    node.scrollTop += group.getBoundingClientRect().top - node.getBoundingClientRect().top
    group.focus({ preventScroll: true })
  }
  // Entry via market coverage and DSH layout changes may start below the fold.
  // Scroll only the range list, never the dialog containing the active editor.
  useLayoutEffect(() => {
    const node = list.current
    const active = node?.querySelector<HTMLElement>('[aria-pressed="true"], [data-selected="true"]')
    if (!node || !active) return
    const top = active.getBoundingClientRect().top - node.getBoundingClientRect().top
    if (top < 38 || top + active.offsetHeight > node.clientHeight)
      node.scrollTop += top - node.clientHeight / 2
  }, [multiple, overflow])
  const ids = coverage.map((t) => t.sample_id)
  const changed = ids.filter((id) => pending.has(id)).length
  const configured = coverage.filter(
    (t) => !pending.has(t.sample_id) && hasSetting(draft, t),
  ).length
  const outside = batch ? [...pending].filter((id) => !batch.includes(id)) : []
  const choose = (group: string[]) => select({ target, batch: toggleTargets(batch ?? [], group) })
  const toggleBatch = () => {
    if (!batch) select({ target, batch: target ? [target] : [] })
    else select({ target: batch.includes(target) ? target : (batch[0] ?? target) })
  }
  const groupButton = (group: string[], name: string) => {
    const all = group.every((id) => batch?.includes(id))
    return (
      <button
        type="button"
        className={css.toggle}
        disabled={busy}
        aria-label={(all ? '取消全选' : '全选') + name}
        onClick={() => choose(group)}
      >
        {all ? '取消全选' : '全选'}
      </button>
    )
  }
  function item(t?: Coverage) {
    const id = t?.sample_id ?? ''
    const label = t ? targetLabel(t) : '沪深默认范围'
    const changed = pending.has(id)
    const status = changed ? '待保存' : !t ? '' : hasSetting(draft, t) ? '已单独设置' : '跟随默认'
    const content = (
      <>
        <span className={css.name}>
          {t
            ? (capabilityLabels[t.capability] ?? t.capability) +
              ' · ' +
              (upstreamLabels[t.upstream] ?? t.upstream)
            : label}
        </span>
        {status && (
          <span className={css.status} data-changed={changed}>
            {status}
          </span>
        )}
      </>
    )
    return batch ? (
      <label key={id} className={css.item} data-selected={batch.includes(id)}>
        <input
          type="checkbox"
          disabled={busy}
          aria-label={label}
          aria-description={status}
          checked={batch.includes(id)}
          onChange={() => choose([id])}
        />
        {content}
      </label>
    ) : (
      <button
        key={id}
        className={css.item}
        disabled={busy}
        type="button"
        aria-label={label}
        aria-description={status}
        aria-pressed={id === target}
        onClick={() => select({ target: id })}
      >
        {content}
      </button>
    )
  }
  return (
    <section className={css.sidebar} aria-label="适用范围">
      <div className={css.head}>
        <h3>适用范围</h3>
        {ids.length > 1 && (
          <Button variant="outline" type="button" size="sm" disabled={busy} onClick={toggleBatch}>
            {batch ? '逐项调整' : '批量设置'}
          </Button>
        )}
      </div>
      <p className={css.hint} aria-live="polite">
        {!batch
          ? '各范围可同时生效，切换不会停用其他项。'
          : outside.length
            ? '另有 ' + outside.length + ' 个未选范围的修改会一起保存。'
            : '勾选仅用于批量修改，不影响启用状态。'}
      </p>
      {overflow && (
        <div className={css.shortcuts}>
          <span>定位</span>
          {groups.map(([code, name]) => (
            <button
              type="button"
              key={code}
              aria-label={'定位到' + name}
              className={css.toggle}
              onClick={() => jump(code)}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      {batch && (
        <div className={css.group}>
          <span aria-live="polite">
            已选 {batch.length} / {ids.length} 项
          </span>
          {groupButton(ids, '所有范围')}
        </div>
      )}
      <div className={css.list} ref={list}>
        {!batch && item()}
        {groups.map(([code, name]) => {
          const rows = coverage.filter((t) => t.market === code)
          return (
            <div key={code} role="group" aria-label={name} data-market={code} tabIndex={-1}>
              <div className={css.group}>
                <span>
                  {name} · {rows.length}
                </span>
                {batch &&
                  groupButton(
                    rows.map((t) => t.sample_id),
                    name,
                  )}
              </div>
              {rows.map((t) => item(t))}
            </div>
          )
        })}
      </div>
      {!batch && ids.length > 0 && (
        <div className={css.summary}>
          共 {ids.length} 个具体范围，
          {changed ? changed + ' 个待保存' : configured + ' 个已单独设置'}
        </div>
      )}
    </section>
  )
}
