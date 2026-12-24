import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { directorySources, type DirectorySource } from '../../entities/directory-issues.js'
import { useDirectorySetup } from '../data-sources/DirectorySettings.js'
import { useEffect, useId, useRef, useState } from 'react'
import css from '../Form.module.css'
import { errorText, request } from '../shared/api.js'
import {
  canRetrySearch,
  counterNote,
  selectionRestriction,
  type SelectionPurpose,
  marketLabel,
  searchMessage,
  setupIssues,
  selectableSecurities,
  type SearchResult,
} from './search-model.js'
import type { Security } from './types.js'
import { ManualSecurity } from './ManualSecurity.js'
export function SecurityPicker({
  value,
  onChange,
  locked = false,
  disabled = false,
  stocksOnly = false,
  purpose = 'strategy',
}: {
  value?: Security
  onChange: (value?: Security) => void
  locked?: boolean
  disabled?: boolean
  stocksOnly?: boolean
  purpose?: SelectionPurpose
}) {
  const [query, setQuery] = useState(value?.name || ''),
    [revision, setRevision] = useState(0),
    [open, setOpen] = useState(false)
  const [rows, setRows] = useState<Security[]>([]),
    [loading, setLoading] = useState(false),
    [message, setMessage] = useState(''),
    [retryable, setRetryable] = useState(false)
  const [active, setActive] = useState(-1)
  const setup = useDirectorySetup()
  const [sources, setSources] = useState<DirectorySource[]>([])
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!open || !query.trim() || value || locked) return
    const abort = new AbortController()
    setRows([])
    setLoading(true)
    setSources([])
    setMessage('')
    setRetryable(false)
    setActive(-1)
    const timer = setTimeout(() => {
      void request<SearchResult>('security-search', { query: query.trim() }, abort.signal)
        .then((data) => {
          if (!abort.signal.aborted) {
            setRows(selectableSecurities(data))
            setMessage(searchMessage(data))
            setSources(directorySources(setupIssues(data)))
            setRetryable(canRetrySearch(data))
          }
        })
        .catch((e) => {
          if (!abort.signal.aborted) {
            setMessage(errorText(e))
            setRetryable(true)
          }
        })
        .finally(() => {
          if (!abort.signal.aborted) setLoading(false)
        })
    }, 250)
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [query, revision, open, value, locked])
  const select = (item: Security) => {
    if (stocksOnly && item.kind && item.kind !== 'stock') {
      setMessage('当前策略验证仅支持股票。')
      return
    }
    if (
      item.kind === 'index' ||
      (item.kind === 'fund' && !item.instrument_key) ||
      item.usable_for_confirmation === false ||
      (item.expires_at != null && item.expires_at * 1000 <= Date.now())
    ) {
      setMessage(
        item.kind === 'index'
          ? '指数可用于研究，不能记录为持仓或成交。'
          : '证券交易身份未核实或已过期，请重新搜索。',
      )
      setRetryable(item.kind !== 'index')
      return
    }
    const restriction = selectionRestriction(item, purpose)
    if (restriction) {
      setMessage(restriction)
      return
    }
    onChange(item)
    setQuery(item.name)
    setMessage('')
    setActive(-1)
    setOpen(false)
    input.current?.focus()
  }
  if (locked && value)
    return (
      <div className={css.security}>
        <small>本次记录的证券</small>
        <strong>{value.name}</strong>
        <span>
          {[value.code, marketLabel(value), '此次记录保留原证券'].filter(Boolean).join(' · ')}
        </span>
      </div>
    )
  return (
    <div
      className={css.picker}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false)
      }}
    >
      <label htmlFor={id}>证券名称或代码</label>
      <div className={css.pickerField}>
        <input
          id={id}
          ref={input}
          role="combobox"
          aria-expanded={open && !value}
          aria-controls={`${id}-results`}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
          autoComplete="off"
          disabled={disabled}
          maxLength={100}
          value={query}
          placeholder={stocksOnly ? '搜索沪深股票名称或代码' : '搜索股票、基金或指数'}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value)
            onChange(undefined)
            setRows([])
            setMessage('')
            setRetryable(false)
            setOpen(true)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && open) {
              e.preventDefault()
              e.stopPropagation()
              setOpen(false)
            }
            if (e.key === 'ArrowDown' && rows.length > 0) {
              e.preventDefault()
              setActive((i) => Math.min(i + 1, rows.length - 1))
            }
            if (e.key === 'ArrowUp' && rows.length > 0) {
              e.preventDefault()
              setActive((i) => Math.max(i - 1, 0))
            }
            if (e.key === 'Enter' && open && !value && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (rows[active]) select(rows[active])
            }
          }}
        />
        {open && !value && query.trim() && (
          <div className={css.results}>
            {loading && (
              <div className={css.resultStatus} role="status">
                <span>正在搜索…</span>
              </div>
            )}
            {message && (
              <div className={css.resultStatus} role="status">
                <span>{message}</span>
                {setup && sources.length ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setOpen(false)
                      setup({
                        sources,
                        resume: () => {
                          if (!input.current?.isConnected) return
                          // The browser may already have restored focus on dialog.close().
                          // Reopen explicitly even when a second focus event won't fire.
                          input.current.focus({ preventScroll: true })
                          setOpen(true)
                          setRevision((n) => n + 1)
                        },
                      })
                    }}
                  >
                    去配置
                  </Button>
                ) : (
                  retryable && (
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setRevision((n) => n + 1)}
                    >
                      重试
                    </Button>
                  )
                )}
              </div>
            )}
            <ul id={`${id}-results`} role="listbox" aria-label="证券搜索结果">
              {rows.map((row, i) => (
                <li
                  key={`${row.entity_id || row.code}:${row.exchange || ''}`}
                  id={`${id}-${i}`}
                  role="option"
                  aria-selected={i === active}
                >
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => select(row)}
                  >
                    <strong>
                      {typeof row.attributes?.chinese_name === 'string'
                        ? row.attributes.chinese_name + ' · ' + row.name
                        : row.name}
                    </strong>
                    <span>
                      {row.code} · {row.type} · {marketLabel(row)}
                      {selectionRestriction(row, purpose)
                        ? row.exchange === 'HKEX' && purpose !== 'strategy'
                          ? ' · 仅供研究和自选'
                          : ' · 此处不可选'
                        : row.kind === 'index'
                          ? ' · 仅供研究'
                          : row.kind === 'fund' && !row.instrument_key
                            ? ' · 暂不可选为持仓'
                            : ''}
                      {counterNote(row) && ' · ' + counterNote(row)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {value ? (
        <div className={css.selected}>
          <strong>{value.name}</strong>
          <span>
            {[value.code, value.type, marketLabel(value) || '已选择', counterNote(value)]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
      ) : null}
      {!value && <ManualSecurity select={select} disabled={disabled} stocksOnly={stocksOnly} />}
    </div>
  )
}
