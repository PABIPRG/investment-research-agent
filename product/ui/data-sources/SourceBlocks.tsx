import { Button, IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { useId, useRef, useState } from 'react'
import { DetailPanel } from '../DetailPanel.js'
import { SearchInput } from '../shared/SearchInput.js'
import { sourceGroups } from './coverage.js'
import { toggleTargets } from './scope-editor.js'
import { forUpstream, type DataPlaneState } from './model.js'
import type { useSourceSettings } from './useSourceSettings.js'
import page from '../shared/Page.module.css'
import css from './DataPlane.module.css'
import styles from './Upstream.module.css'

type Group = ReturnType<typeof sourceGroups>[number]
type Controls = { busy: boolean; execute: ReturnType<typeof useSourceSettings>['execute'] }

async function changeSources(execute: Controls['execute'], groups: Group[], enabled: boolean) {
  const rows = groups.map((group) => group.row)
  const failure = await execute(forUpstream(rows, enabled))
  if (!failure) return
  if (failure.unconfirmed) {
    // A lost response may follow a committed change. Only use the refreshed state, never replay it.
    const latest = failure.latest?.upstreams
    if (!latest) return { message: '未能核对结果，请返回数据服务刷新名单。' }
    const current = rows.map((row) => latest.find((item) => item.upstream === row.upstream))
    if (current.every((item) => item?.enabled === enabled)) return
    if (current.every((item, i) => item?.revision === rows[i].revision))
      return { message: '连接中断，已核对名单，所选来源没有变化。可重试。', retry: true }
  }
  if (failure.refreshedConflict || failure.unconfirmed)
    return { message: '来源设置已改变，名单已刷新，请重新选择。' }
  return { message: failure.message }
}

function SourceImpact({ group, id }: { group: Group; id?: string }) {
  const count = group.accounts.length
  const impact = group.row.enabled ? '会影响' : '已影响'
  return (
    <span className={css.identity}>
      <span className={styles.title}>
        <span>{group.label}</span>
        <span className={styles.services} id={id && id + '-impact'}>
          {count ? (
            <>
              {impact} <b className={styles.count}>{count}</b> 项服务
            </>
          ) : (
            '暂无关联服务'
          )}
        </span>
      </span>
      {count > 0 && (
        <span className={styles.services} id={id}>
          {group.accounts.map((c) => c.display_name).join('、')}
        </span>
      )}
    </span>
  )
}

function BlockPicker({
  available,
  busy,
  execute,
  close,
}: Controls & {
  available: Group[]
  close: (selected?: Group[]) => void
}) {
  const name = useId()
  const [query, setQuery] = useState('')
  const [choices, choose] = useState<string[]>([])
  const [error, setError] = useState<string>()
  const text = query.trim().toLowerCase()
  const options = available.filter((group) =>
    [group.label, group.row.upstream, ...group.accounts.map((c) => c.display_name)].some((value) =>
      value.toLowerCase().includes(text),
    ),
  )
  // Filtering only changes the visible rows. Always review and submit the same selection.
  const selected = available.filter((group) => choices.includes(group.row.upstream))
  const count = selected.length
  const names = selected.map((group) => group.label).join('、')
  const affected = new Set(selected.flatMap((group) => group.accounts.map((c) => c.connection_id)))
  const confirm =
    count > 1 ? '屏蔽 ' + count + ' 项' : count ? '屏蔽' + selected[0].label : '确认屏蔽'
  const submit = async () => {
    if (!count || busy) return
    setError(undefined)
    const failure = await changeSources(execute, selected, false)
    if (failure) {
      if (!failure.retry) {
        choose([])
        setQuery('')
      }
      setError(failure.message)
    } else close(selected)
  }
  return (
    <DetailPanel
      compact
      stableHeight
      title="屏蔽指定来源"
      close={() => {
        if (!busy) close()
      }}
      footer={
        <>
          {error && (
            <p role="alert" className={css.warn}>
              {error}
            </p>
          )}
          <div className={css.dialogActions}>
            <div role="status" className={styles.selection}>
              {count > 2 ? (
                <details>
                  <summary>
                    已选 <b className={styles.count}>{count}</b> 项
                  </summary>
                  <span>{names}</span>
                </details>
              ) : (
                count > 0 && <span>已选 {names}</span>
              )}
              {count > 1 && (
                <span>
                  共影响 <b className={styles.count}>{affected.size}</b> 项服务
                </span>
              )}
            </div>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => close()}>
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={!count || busy}
              onClick={() => void submit()}
            >
              {busy ? '正在屏蔽…' : confirm}
            </Button>
          </div>
        </>
      }
    >
      <div className={styles.search}>
        <SearchInput
          compact
          placeholder="搜索来源或服务"
          aria-label="搜索来源或服务"
          disabled={busy}
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
        <p className={css.note}>
          可多选。屏蔽后，各项服务将停止从所选来源取数，尚未返回的结果也会丢弃。
        </p>
      </div>
      <div role="group" aria-label="可屏蔽的来源">
        {options.map((group) => (
          <label key={group.row.upstream} className={styles.option}>
            <SourceImpact group={group} id={name + '-' + group.row.upstream} />
            <input
              type="checkbox"
              aria-label={group.label}
              aria-describedby={`${name}-${group.row.upstream}-impact ${name}-${group.row.upstream}`}
              disabled={busy}
              checked={choices.includes(group.row.upstream)}
              onChange={() => {
                setError(undefined)
                choose((current) => toggleTargets(current, [group.row.upstream]))
              }}
            />
          </label>
        ))}
        {!options.length && (
          <p role="status" className={styles.empty}>
            {available.length ? '没有匹配的来源或服务' : '所有来源均已屏蔽'}
          </p>
        )}
      </div>
    </DetailPanel>
  )
}

export function SourceBlocks({ state, busy, execute }: Controls & { state: DataPlaneState }) {
  const [adding, setAdding] = useState(false)
  const [feedback, setFeedback] = useState<{ error?: string; notice?: string }>()
  const root = useRef<HTMLElement>(null)
  const groups = sourceGroups(state)
  const blocked = groups.filter((group) => !group.row.enabled)
  const available = groups.filter((group) => group.row.enabled)
  if (!groups.length) return null
  const close = (selected?: Group[]) => {
    setAdding(false)
    if (!selected?.length) return
    setFeedback({ notice: '已屏蔽' + selected.map((group) => group.label).join('、') })
    requestAnimationFrame(() => {
      const row = root.current?.querySelector<HTMLElement>(
        '[data-source="' + CSS.escape(selected[0].row.upstream) + '"]',
      )
      row?.scrollIntoView({
        block: 'nearest',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      })
    })
  }
  const release = async (group: Group) => {
    if (busy) return
    setFeedback(undefined)
    const failure = await changeSources(execute, [group], true)
    if (failure) {
      setFeedback({ error: failure.message })
      return
    }
    setFeedback({ notice: '已解除对' + group.label + '的屏蔽' })
    requestAnimationFrame(() =>
      root.current?.querySelector('button')?.focus({ preventScroll: true }),
    )
  }
  return (
    <section ref={root} className={styles.blocks} aria-label="来源屏蔽名单">
      <div className={styles.heading}>
        {blocked.length > 0 && <h3>已屏蔽的来源</h3>}
        {available.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            aria-haspopup="dialog"
            onClick={() => {
              setFeedback(undefined)
              setAdding(true)
            }}
          >
            {blocked.length ? (
              <>
                <span aria-hidden="true">＋</span>添加屏蔽来源
              </>
            ) : (
              <>
                屏蔽指定来源
                <IconChevronRightOutlineRegular size={14} />
              </>
            )}
          </Button>
        )}
      </div>
      {feedback?.error && (
        <p role="alert" className={css.warn}>
          {feedback.error}
        </p>
      )}
      {feedback?.notice && (
        <p role="status" className={page.srOnly}>
          {feedback.notice}
        </p>
      )}
      {blocked.length > 0 && (
        <ul className={css.list}>
          {blocked.map((group) => (
            <li className={styles.block} key={group.row.upstream} data-source={group.row.upstream}>
              <SourceImpact group={group} />
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={'解除屏蔽' + group.label}
                disabled={busy}
                onClick={() => void release(group)}
              >
                解除屏蔽
              </Button>
            </li>
          ))}
        </ul>
      )}
      {adding && <BlockPicker {...{ available, busy, execute }} close={close} />}
    </section>
  )
}
