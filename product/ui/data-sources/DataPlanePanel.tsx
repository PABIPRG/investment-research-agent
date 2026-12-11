import { useEffect, useState } from 'react'
import { ReadStatus } from '../shared/ReadStatus.js'
import { ReadFeedback } from '../shared/ReadFeedback.js'
import { readFailure, type ReadFailure } from '../shared/read-failure.js'
import controls from '../shared/Controls.module.css'
import {
  fetchDataPlane,
  runDataPlaneCommand,
  capabilityLabels,
  tierLabels,
  healthLabels,
  scopeNote,
  tierNote,
  type ConnectionTestResult,
  type DataPlaneState,
  type ProviderView,
} from './model.js'
import { ProviderConfigDialog } from './ProviderConfigDialog.js'
import css from './DataPlane.module.css'

type TestState = { loading: boolean; result?: ConnectionTestResult; error?: string }

export function DataPlanePanel() {
  const [state, setState] = useState<DataPlaneState>()
  const [reading, setReading] = useState(true)
  const [readIssue, setReadIssue] = useState<ReadFailure>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [configuring, setConfiguring] = useState<ProviderView>()
  const [tests, setTests] = useState<Record<string, TestState>>({})
  const refresh = async () => {
    setReading(true)
    try {
      setState(await fetchDataPlane())
      setReadIssue(undefined)
    } catch (e) {
      setReadIssue(readFailure(e))
    } finally {
      setReading(false)
    }
  }
  useEffect(() => {
    void refresh()
  }, [])
  const command = async (work: () => Promise<void>) => {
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
  const toggle = (provider: ProviderView) =>
    command(async () => {
      if (!provider.enabled && provider.requires_config && !provider.configured) {
        setError('该数据源需要先填写凭据，请在弹出的配置框中完成。')
        setConfiguring(provider)
        return
      }
      await runDataPlaneCommand('preferences', {
        updates: [{ provider_id: provider.provider_id, enabled: !provider.enabled }],
      })
      setMessage(`已${provider.enabled ? '停用' : '启用'} ${provider.display_name}。`)
      await refresh()
    })
  const move = (provider: ProviderView, delta: -1 | 1) => {
    const list = state?.providers ?? []
    const index = list.findIndex((item) => item.provider_id === provider.provider_id)
    const neighbor = list[index + delta]
    if (!neighbor) return
    const updates =
      provider.priority !== neighbor.priority
        ? [
            { provider_id: provider.provider_id, priority: neighbor.priority },
            { provider_id: neighbor.provider_id, priority: provider.priority },
          ]
        : delta < 0
          ? provider.priority > 1
            ? [{ provider_id: provider.provider_id, priority: provider.priority - 1 }]
            : [{ provider_id: neighbor.provider_id, priority: 2 }]
          : provider.priority < 1000
            ? [{ provider_id: provider.provider_id, priority: provider.priority + 1 }]
            : [{ provider_id: neighbor.provider_id, priority: 999 }]
    void command(async () => {
      await runDataPlaneCommand('preferences', { updates })
      setMessage(`已调整 ${provider.display_name} 的优先级。`)
      await refresh()
    })
  }
  const testConnection = (provider: ProviderView) =>
    command(async () => {
      setTests((prev) => ({ ...prev, [provider.provider_id]: { loading: true } }))
      try {
        const response = await runDataPlaneCommand('test_connection', {
          provider_id: provider.provider_id,
        })
        setTests((prev) => ({
          ...prev,
          [provider.provider_id]: {
            loading: false,
            result: response.result as ConnectionTestResult,
          },
        }))
        await refresh()
      } catch (e) {
        setTests((prev) => ({
          ...prev,
          [provider.provider_id]: {
            loading: false,
            error: e instanceof Error ? e.message : '测试未完成',
          },
        }))
      }
    })
  const providers = state?.providers ?? []
  const cache = state?.cache_stats
  return (
    <section className={`${css.root} ${controls.controls}`} aria-label="行情与基础数据源">
      <header className={css.header}>
        <div>
          <h3>行情与基础数据源</h3>
          <p className={css.note}>{scopeNote}</p>
          <p className={css.note}>{tierNote}</p>
        </div>
        <button disabled={busy || reading} onClick={() => void refresh()}>
          刷新数据源
        </button>
      </header>
      <ReadStatus loading={reading} hasData={!!state} label="正在加载数据源状态…" compact />
      <ReadFeedback
        error={readIssue?.title}
        failure={readIssue}
        subject="数据源状态"
        hasData={!!state}
        retry={() => void refresh()}
        retrying={reading || busy}
      />
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {state && (
        <p className={css.cacheSummary}>
          本地日线缓存：<strong>{cache ? cache.total_bars : 0}</strong> 根 K 线 ·{' '}
          <strong>{cache ? cache.symbols : 0}</strong> 只标的
          {cache ? '' : '（缓存未启用）'}
        </p>
      )}
      <ul className={css.list}>
        {providers.map((provider, index) => {
          const test = tests[provider.provider_id]
          return (
            <li className={css.card} key={provider.provider_id}>
              <div className={css.cardHead}>
                <strong>{provider.display_name}</strong>
                <span className={css.tier} data-tier={provider.tier}>
                  {provider.tier} {tierLabels[provider.tier] ?? provider.tier_label}
                </span>
                <span className={css.order}>
                  第 {index + 1} 位 · 优先级 {provider.priority}
                </span>
                {provider.supports_volume_verified && <span className={css.order}>成交量核验</span>}
              </div>
              <p className={css.note}>{provider.description}</p>
              <div className={css.actions}>
                <button
                  aria-pressed={provider.enabled}
                  disabled={busy}
                  onClick={() => void toggle(provider)}
                >
                  {provider.enabled ? '停用' : '启用'}
                </button>
                <button
                  disabled={busy || index === 0}
                  aria-label={`上移 ${provider.display_name}`}
                  onClick={() => move(provider, -1)}
                >
                  上移
                </button>
                <button
                  disabled={busy || index === providers.length - 1}
                  aria-label={`下移 ${provider.display_name}`}
                  onClick={() => move(provider, 1)}
                >
                  下移
                </button>
                {provider.config_schema.length > 0 && (
                  <button disabled={busy} onClick={() => setConfiguring(provider)}>
                    配置凭据
                  </button>
                )}
                <button
                  disabled={busy || test?.loading}
                  onClick={() => void testConnection(provider)}
                >
                  {test?.loading ? '测试中…' : '测试连接'}
                </button>
              </div>
              <div className={css.meta}>
                <span>
                  能力：
                  {provider.capabilities.map((item) => capabilityLabels[item] ?? item).join('、') ||
                    '—'}
                </span>
                <span>
                  健康：
                  {healthLabels[provider.health?.status] ?? provider.health?.status ?? '未检测'}
                  {provider.health?.last_error_message
                    ? `（${provider.health.last_error_message}）`
                    : ''}
                </span>
                {!provider.configured && provider.requires_config && (
                  <span className={css.warn}>尚未配置凭据，启用前需先填写。</span>
                )}
              </div>
              {test && !test.loading && (
                <p className={css.testResult} role="status">
                  {test.error
                    ? `测试失败：${test.error}`
                    : `测试结果：${
                        test.result?.status
                          ? (healthLabels[test.result.status] ?? test.result.status)
                          : '未知'
                      }${
                        typeof test.result?.latency_ms === 'number'
                          ? ` · 耗时 ${test.result.latency_ms} ms`
                          : ''
                      }${test.result?.message ? ` · ${test.result.message}` : ''}${
                        test.result?.error_code ? ` · ${test.result.error_code}` : ''
                      }`}
                </p>
              )}
            </li>
          )
        })}
      </ul>
      <section className={css.custom}>
        <h4>自定义数据源（HTTP / MCP）</h4>
        <p className={css.note}>
          多态扩展槽已预留；当前版本仅启用内置适配器，自定义 HTTP / MCP 数据源暂不开放。
        </p>
        <button disabled title="当前版本仅启用内置适配器">
          + 添加自定义 HTTP/MCP 数据源
        </button>
      </section>
      {configuring && (
        <ProviderConfigDialog
          provider={configuring}
          onClose={() => setConfiguring(undefined)}
          onSaved={async () => {
            setTests((prev) => {
              const next = { ...prev }
              delete next[configuring.provider_id]
              return next
            })
            await refresh()
            setMessage('配置已保存到本实例；密钥只写入本地数据库，绝不回显。')
          }}
        />
      )}
    </section>
  )
}
