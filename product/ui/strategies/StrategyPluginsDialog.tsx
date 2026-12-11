import { useCallback, useEffect, useState } from 'react'
import { DetailPanel } from '../DetailPanel.js'
import {
  fetchStrategyPlugins,
  runStrategyPluginCommand,
  pluginStatusLabels,
  tierLabels,
  trustLabels,
  type StrategyPluginView,
} from './plugin-model.js'
import { LocalPluginInstall } from './LocalPluginInstall.js'
import css from './StrategyPlugins.module.css'

const rowKey = (plugin: StrategyPluginView) => `${plugin.package_id}@${plugin.version}`

/** 策略包管理：官方内置只读展示 + 自定义包启停/卸载/导出；本地安装见 LocalPluginInstall。 */
export function StrategyPluginsDialog({ close }: { close: () => void }) {
  const [plugins, setPlugins] = useState<StrategyPluginView[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [confirmUninstall, setConfirmUninstall] = useState('')
  const reload = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setPlugins(await fetchStrategyPlugins())
    } catch (e) {
      setError(e instanceof Error ? e.message : '策略包列表读取失败，请重试。')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    void reload()
  }, [reload])
  const announce = (message: string) => {
    setNotice(message)
    void reload()
  }
  const runAction = async (
    plugin: StrategyPluginView,
    operation: 'status' | 'uninstall',
    payload: Record<string, unknown>,
    success: (result: any) => string,
  ) => {
    setBusy(true)
    setError('')
    setNotice('')
    setConfirmUninstall('')
    try {
      setNotice(success(await runStrategyPluginCommand(operation, payload)))
      await reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作未完成，请重试。')
    } finally {
      setBusy(false)
    }
  }
  const exportZip = async (plugin: StrategyPluginView) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await runStrategyPluginCommand('export', {
        package_id: plugin.package_id,
        version: plugin.version,
      })
      const bytes = Uint8Array.from(atob(String(result.zip_base64)), (c) => c.charCodeAt(0))
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }))
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${rowKey(plugin)}.hhstrat.zip`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      setNotice(`已导出 ${plugin.display_name}（${rowKey(plugin)}）。`)
    } catch (e) {
      setError(e instanceof Error ? e.message : '导出未完成，请重试。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <DetailPanel title="策略包" close={close} compact>
      <p className={css.note}>
        官方内置包只读，不可停用或卸载；本地安装仅接受 .hhstrat.zip，先预览确认再安装。Tier 2/3
        策略包当前版本暂不支持。
      </p>
      {error && (
        <p role="alert" className={css.error}>
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className={css.notice}>
          {notice}
        </p>
      )}
      {loading && <p className={css.note}>正在加载策略包列表…</p>}
      <ul className={css.list}>
        {plugins.map((plugin) => {
          const key = rowKey(plugin)
          const manageable = !plugin.builtin && ['installed', 'disabled'].includes(plugin.status)
          return (
            <li className={css.card} key={key}>
              <div className={css.cardHead}>
                <strong>{plugin.display_name || plugin.package_id}</strong>
                <span className={css.badges}>
                  <span className={css.badge}>{tierLabels[plugin.tier] ?? plugin.tier}</span>
                  <span className={css.badge}>
                    {trustLabels[plugin.trust_level] ?? plugin.trust_level}
                  </span>
                  <span
                    className={css.badge}
                    data-tone={plugin.status === 'installed' ? 'ok' : undefined}
                  >
                    {pluginStatusLabels[plugin.status] ?? plugin.status}
                  </span>
                  {plugin.data_requirements?.requires_volume_verified && (
                    <span className={css.badge} data-tone="warn">
                      成交量核验
                    </span>
                  )}
                </span>
              </div>
              <p className={css.meta}>
                {key}
                {plugin.summary ? ` · ${plugin.summary}` : ''}
              </p>
              <div className={css.actions}>
                <button disabled={busy} onClick={() => void exportZip(plugin)}>
                  导出 .hhstrat.zip
                </button>
                {manageable && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      void runAction(
                        plugin,
                        'status',
                        {
                          package_id: plugin.package_id,
                          version: plugin.version,
                          status: plugin.status === 'installed' ? 'disabled' : 'installed',
                        },
                        (result) =>
                          `${plugin.display_name} 已${result.status === 'installed' ? '启用' : '停用'}。`,
                      )
                    }
                  >
                    {plugin.status === 'installed' ? '停用' : '启用'}
                  </button>
                )}
                {!plugin.builtin && (
                  <button disabled={busy} onClick={() => setConfirmUninstall(key)}>
                    卸载
                  </button>
                )}
              </div>
              {confirmUninstall === key && (
                <div className={css.confirm} role="alert">
                  <p>
                    确认卸载 {plugin.display_name}（{key}
                    ）？无历史策略引用时会清理本地包文件；存在引用时只读保留。
                  </p>
                  <div className={css.dialogActions}>
                    <button
                      disabled={busy}
                      onClick={() =>
                        void runAction(
                          plugin,
                          'uninstall',
                          { package_id: plugin.package_id, version: plugin.version },
                          (result) =>
                            result.files_removed
                              ? '已卸载，并清理本地包文件。'
                              : result.preserved_for_references
                                ? '已卸载；因存在历史策略引用，包文件只读保留。'
                                : '已卸载。',
                        )
                      }
                    >
                      确认卸载
                    </button>
                    <button disabled={busy} onClick={() => setConfirmUninstall('')}>
                      取消
                    </button>
                  </div>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      <LocalPluginInstall onInstalled={announce} />
    </DetailPanel>
  )
}
