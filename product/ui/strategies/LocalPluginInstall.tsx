import { Fragment, useRef, useState } from 'react'
import {
  runStrategyPluginCommand,
  tierLabels,
  trustLabels,
  type InstallPreview,
} from './plugin-model.js'
import { StrategyDownloads } from './StrategyDownloads.js'
import css from './StrategyPlugins.module.css'

const MAX_ZIP_BYTES = 2 * 1024 * 1024

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

/** 本地 .hhstrat.zip 两阶段安装：先预览确认卡，用户确认后才提交安装。 */
export function LocalPluginInstall({
  onSelect,
  onInstalled,
}: {
  onSelect: () => void
  onInstalled: (notice: string) => void
}) {
  const [busy, setBusy] = useState(false),
    [zipBase64, setZipBase64] = useState(''),
    [preview, setPreview] = useState<InstallPreview>(),
    [error, setError] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const clear = () => {
    setZipBase64('')
    setPreview(undefined)
    setError('')
    if (fileInput.current) fileInput.current.value = ''
  }
  const pickFile = async (picked?: File) => {
    clear()
    if (!picked) return
    onSelect()
    if (/^huohuo-strategy-author(?: ?\(\d+\))?\.zip$/i.test(picked.name))
      return setError('请先解压开发资料包，再从 examples 目录选择单个 .hhstrat.zip 示例。')
    if (!/\.zip$/i.test(picked.name)) return setError('只接受 .zip 策略包文件（.hhstrat.zip）。')
    if (picked.size > MAX_ZIP_BYTES) return setError('策略包超过 2 MB 上限，请精简包内容后重试。')
    setBusy(true)
    try {
      const base64 = toBase64(new Uint8Array(await picked.arrayBuffer()))
      setZipBase64(base64)
      setPreview(await runStrategyPluginCommand('preview-install', { zip_base64: base64 }))
    } catch (e) {
      setError(e instanceof Error ? e.message : '预览失败，请重试。')
    } finally {
      setBusy(false)
    }
  }
  const confirmInstall = async () => {
    if (!zipBase64 || !preview) return
    setBusy(true)
    setError('')
    try {
      await runStrategyPluginCommand('install', { zip_base64: zipBase64 })
      onInstalled(`已安装 ${preview.display_name}（${preview.package_id}@${preview.version}）。`)
      clear()
    } catch (e) {
      setError(e instanceof Error ? e.message : '安装未完成，列表未变化。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <StrategyDownloads busy={busy} choose={() => fileInput.current?.click()} />
      <input
        ref={fileInput}
        hidden
        aria-label="选择策略包文件"
        type="file"
        accept=".zip,.hhstrat.zip"
        disabled={busy}
        onChange={(event) => void pickFile(event.target.files?.[0])}
      />
      {error && (
        <p role="alert" className={css.error}>
          {error}
        </p>
      )}
      {busy && !preview && (
        <p role="status" className={css.note}>
          正在校验并生成安装预览…
        </p>
      )}
      {preview && (
        <div className={css.previewCard}>
          <h3 className={css.sectionHead}>安装预览</h3>
          <dl>
            {(
              [
                ['策略包名称', preview.display_name],
                ['规则摘要', preview.summary],
                ['包标识', `${preview.package_id}@${preview.version}`],
                ['提供者', preview.author?.name || '未知'],
                ['许可证', preview.license],
                ['执行层级', tierLabels[preview.tier] ?? preview.tier],
                ['信任级别', trustLabels[preview.trust_level] ?? preview.trust_level],
                ['风险标签', preview.risk_tags?.length ? preview.risk_tags.join('、') : '无'],
              ] as [string, string][]
            ).map(([label, value]) => (
              <Fragment key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </Fragment>
            ))}
            <dt>内容指纹</dt>
            <dd className={css.fingerprint}>SHA-256 {preview.checksum_sha256}</dd>
          </dl>
          {!!preview.params_summary?.length && (
            <ul className={css.previewParams}>
              {preview.params_summary.map((param) => (
                <li key={param.key}>
                  {param.title}（{param.type}）
                  {param.default !== undefined ? ` · 默认 ${param.default}` : ''}
                  {typeof param.minimum === 'number' ? ` · 最小 ${param.minimum}` : ''}
                  {typeof param.maximum === 'number' ? ` · 最大 ${param.maximum}` : ''}
                </li>
              ))}
            </ul>
          )}
          <p className={css.meta}>免责声明：{preview.disclaimer}</p>
          <div className={css.dialogActions}>
            <button data-variant="primary" disabled={busy} onClick={() => void confirmInstall()}>
              {busy ? '正在安装…' : '确认安装'}
            </button>
            <button disabled={busy} onClick={clear}>
              取消
            </button>
          </div>
        </div>
      )}
    </>
  )
}
