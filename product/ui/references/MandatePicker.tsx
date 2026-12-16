import { useEffect, useId, useRef, useState } from 'react'
import type { MandateCandidate, MandateOption } from './types.js'
import { loadMandateCandidates } from './candidates.js'
import css from './References.module.css'
import { SearchInput } from '../shared/SearchInput.js'

/** Transient search UI only. DSH owns selection CAS, reference tokens and drafts. */
export function MandatePicker({
  panelId,
  back,
  select,
  viewMandates,
  initialQuery = '',
}: {
  panelId: string
  back: () => void
  select: (candidate: MandateOption) => boolean
  viewMandates: () => void
  initialQuery?: string
}) {
  const [query, setQuery] = useState(initialQuery),
    [attempt, setAttempt] = useState(0)
  const [rows, setRows] = useState<readonly MandateCandidate[]>([])
  const [loading, setLoading] = useState(true),
    [error, setError] = useState('')
  const [active, setActive] = useState(0)
  const search = useRef<HTMLInputElement>(null),
    list = useRef<HTMLDivElement>(null)
  const id = useId()
  useEffect(() => {
    search.current?.focus()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    setActive(0)
    const timer = setTimeout(
      () => {
        void loadMandateCandidates(query, controller.signal)
          .then((items) => {
            if (controller.signal.aborted) return
            setRows(items)
            setLoading(false)
          })
          .catch(() => {
            if (controller.signal.aborted) return
            setRows([
              {
                kind: 'action',
                label: '重新加载委托',
                message: '委托暂时加载不了',
                action: 'retry',
              },
            ])
            setLoading(false)
          })
      },
      query ? 150 : 0,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, attempt])
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const action = rows[0]?.kind === 'action' ? rows[0] : undefined
  const options = rows.filter((row): row is MandateOption => row.kind === 'reference')
  const expanded = !loading && !action && options.length > 0
  const pick = (row: MandateOption) => {
    if (!select(row)) setError('草稿已变化，请关闭后重新选择委托。')
  }
  return (
    <div id={panelId} className={`${css.menu} ${css.picker}`} role="dialog" aria-label="引用委托">
      <div className={css.pickerHead}>
        <button type="button" onClick={back} aria-label="返回添加菜单">
          ‹
        </button>
        <strong>引用委托</strong>
      </div>
      <SearchInput
        ref={search}
        className={css.search}
        role="combobox"
        aria-expanded={expanded}
        aria-autocomplete="list"
        aria-label="搜索委托"
        placeholder="搜索名称、代码或目标"
        value={query}
        aria-controls={expanded ? id : undefined}
        aria-activedescendant={!loading && options.length ? `${id}-${active}` : undefined}
        onChange={(e) => {
          setQuery(e.target.value)
          setLoading(true)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
          if (e.key === 'Enter') e.preventDefault()
          if (loading || action || !options.length) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setActive(
              (n) => (n + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length,
            )
          } else if (e.key === 'Enter') {
            e.preventDefault()
            pick(options[active])
          }
        }}
      />
      {loading ? (
        <div className={css.pickerState} role="status">
          正在加载委托…
        </div>
      ) : action ? (
        <div className={css.pickerState}>
          <p role={action.action === 'retry' ? 'alert' : 'status'}>{action.message}</p>
          <button
            type="button"
            onClick={() => {
              if (action.action === 'mandates') viewMandates()
              else {
                if (action.action === 'clear') setQuery('')
                setLoading(true)
                setAttempt((n) => n + 1)
                search.current?.focus()
              }
            }}
          >
            {action.label}
          </button>
        </div>
      ) : (
        <div
          ref={list}
          id={id}
          className={css.pickerList}
          role="listbox"
          tabIndex={-1}
          aria-label="选择委托"
        >
          {options.map((row, i) => (
            <button
              key={row.reference}
              id={`${id}-${i}`}
              data-index={i}
              type="button"
              role="option"
              aria-selected={i === active}
              tabIndex={-1}
              onMouseMove={() => setActive(i)}
              onClick={() => pick(row)}
            >
              <span>{row.label}</span>
              <small>{row.description}</small>
            </button>
          ))}
        </div>
      )}
      {!loading && options[0]?.section && (
        <p className={css.hint}>输入名称、代码或目标，查找更多委托</p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
