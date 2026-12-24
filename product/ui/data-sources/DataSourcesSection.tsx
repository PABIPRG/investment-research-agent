import { productFetch } from '../transport.js'
import { ReadStatus } from '../shared/ReadStatus.js'
import { ReadFeedback } from '../shared/ReadFeedback.js'
import { request } from '../shared/api.js'
import { readFailure, type ReadFailure } from '../shared/read-failure.js'
import controls from '../shared/Controls.module.css'
import { Button, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useId, useState } from 'react'
import local from './DataSources.module.css'
import { DataPlanePanel } from './DataPlanePanel.js'
async function api(body?: unknown) {
  const r = await productFetch(
    body ? 'api/huohuo/data-source-command' : 'api/huohuo/data-sources',
    {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    },
  )
  const value = await r.json()
  if (!r.ok) throw Error(value.detail || value.error || '资料源暂时无法连接')
  return value
}
const sections = [
  { value: 'sources', label: '我的数据源' },
  { value: 'coverage', label: '市场覆盖' },
  { value: 'packages', label: '产业链资料包' },
] as const
export function DataSourcesSection() {
  const tabs = useId()
  const [view, setView] = useState<(typeof sections)[number]['value']>('sources')
  const packages = view === 'packages'
  const [state, setState] = useState<any>(),
    [preview, setPreview] = useState<any>()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('')
  const [reading, setReading] = useState(true),
    [readIssue, setReadIssue] = useState<ReadFailure>()
  const [terms, setTerms] = useState(false),
    [query, setQuery] = useState(''),
    [items, setItems] = useState<any[]>([])
  const refresh = async () => {
    setReading(true)
    try {
      setState(await request('data-sources'))
      setReadIssue(undefined)
    } catch (e) {
      const issue = readFailure(e)
      setReadIssue(issue)
      if (issue.kind === 'access') setState(undefined)
    } finally {
      setReading(false)
    }
  }
  useEffect(() => {
    if (packages) void refresh()
  }, [packages])
  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await work()
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作未完成')
    } finally {
      setBusy(false)
    }
  }
  const prepare = (action: string) =>
    run(async () => {
      setPreview(
        await api({
          operation: 'prepare',
          action,
          request_key: crypto.randomUUID(),
          payload: ['bootstrap', 'refresh'].includes(action)
            ? { acknowledge_source_terms: terms }
            : {},
        }),
      )
    })
  const commit = () =>
    run(async () => {
      const result = await api({
        operation: 'commit',
        preview_id: preview.preview_id,
        request_key: preview.request_key,
      })
      if (result.status !== 'committed')
        throw Error(result.error || result.message || '操作未完成，请先刷新状态核对')
      setPreview(undefined)
      setMessage('已完成并保存到本实例。')
      await refresh()
    })
  return (
    <section className={`${local.root} ${controls.controls}`} aria-label="资料源">
      <header className={local.header}>
        <SegmentedControl<(typeof sections)[number]['value']>
          id={tabs}
          label="资料源类别"
          value={view}
          options={sections}
          disabled={busy}
          onChange={setView}
        />
        {packages && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy || reading}
            onClick={() => void refresh()}
          >
            刷新状态
          </Button>
        )}
      </header>
      {/* Keep ARIA targets present without remounting the shared connection state
          or running an extra query for every inactive tab. */}
      {sections.map(
        ({ value }) =>
          value !== view && (
            <div
              key={value}
              hidden
              role="tabpanel"
              id={`${tabs}-${value}-panel`}
              aria-labelledby={`${tabs}-${value}`}
            />
          ),
      )}
      <div id={`${tabs}-${view}-panel`} role="tabpanel" aria-labelledby={`${tabs}-${view}`}>
        {!packages ? (
          <DataPlanePanel coverage={view === 'coverage'} />
        ) : (
          <>
            <ReadStatus loading={reading} hasData={!!state} label="正在加载资料源状态…" compact />
            <ReadFeedback
              error={readIssue?.title}
              failure={readIssue}
              subject="资料源状态"
              hasData={!!state}
              retry={() => void refresh()}
              retrying={reading || busy}
            />
            {error && <p role="alert">{error}</p>}
            {message && <p role="status">{message}</p>}
            <section className={local.source}>
              <header>
                <h3>产业链图谱</h3>
                <strong>
                  {state
                    ? state.available
                      ? '已就绪'
                      : '尚未下载'
                    : reading
                      ? '加载中…'
                      : '状态尚未读到'}
                </strong>
              </header>
              <p>查询公司上下游、材料和产品关系。</p>
              {state && (
                <dl>
                  <div>
                    <dt>最近下载</dt>
                    <dd>
                      {state.downloaded_at
                        ? new Date(state.downloaded_at * 1000).toLocaleString('zh-CN')
                        : '尚未下载'}
                    </dd>
                  </div>
                  <div>
                    <dt>研报增量</dt>
                    <dd>
                      {state.overlay_companies} 家公司 · {state.inferred_links} 条推断关系
                    </dd>
                  </div>
                  <div>
                    <dt>A 股基础清单</dt>
                    <dd>{state.universe_companies} 家公司</dd>
                  </div>
                </dl>
              )}
              <p className={local.note}>
                来源：IDUXGRAPH / iducsite。关系可能含推断，不能替代原始披露。首次下载约 140
                MB，完整查询约需 1 GB 内存。
              </p>
              <label className={local.check}>
                <input
                  type="checkbox"
                  checked={terms}
                  onChange={(e) => setTerms(e.target.checked)}
                  disabled={busy}
                />
                我已知晓并同意遵守该第三方资料的使用条款
              </label>
              <div className={local.actions}>
                <Button
                  variant="primary"
                  disabled={busy || !terms}
                  onClick={() => prepare(state?.available ? 'refresh' : 'bootstrap')}
                >
                  {state?.available ? '更新产业链资料' : '下载产业链资料'}
                </Button>
                <Button variant="ghost" disabled={busy} onClick={() => prepare('refresh_universe')}>
                  更新 A 股基础清单
                </Button>
                {state?.available && (
                  <Button variant="ghost" disabled={busy} onClick={() => prepare('delete')}>
                    删除本地产业链数据包
                  </Button>
                )}
              </div>
              {preview && (
                <section className={local.preview} aria-label="确认资料源操作">
                  <h4>请确认操作范围</h4>
                  <p>{preview.summary}</p>
                  <div className={local.actions}>
                    <Button variant="primary" disabled={busy} onClick={commit}>
                      {busy ? '正在处理…' : '确认执行'}
                    </Button>
                    <Button variant="ghost" disabled={busy} onClick={() => setPreview(undefined)}>
                      暂不执行
                    </Button>
                  </div>
                </section>
              )}
            </section>
            {state?.basic_available && (
              <section className={local.source}>
                <h3>检查资料覆盖</h3>
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    run(async () => {
                      const result = await api({
                        operation: 'query',
                        path: '/companies',
                        params: { keyword: query, limit: 12 },
                      })
                      if (result.status !== 'ok') throw Error(result.error)
                      setItems(result.data.items)
                    })
                  }}
                >
                  <label>
                    公司名称或代码
                    <input
                      value={query}
                      maxLength={100}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </label>
                  <Button type="submit" variant="primary" disabled={busy}>
                    查询覆盖
                  </Button>
                </form>
                <ul>
                  {items.map((item) => (
                    <li key={item.code}>
                      {item.name} <small>{item.code}</small>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </section>
  )
}
