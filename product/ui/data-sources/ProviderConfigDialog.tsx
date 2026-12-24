import { Select } from '../shared/Select.js'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useState } from 'react'
import { DetailPanel, revealDialogAlert } from '../DetailPanel.js'
import { runDataPlaneCommand, type ConfigFieldSpec, type ProviderView } from './model.js'
import css from './DataPlane.module.css'

type Draft = Record<string, string | boolean>

function initialDraft(provider: ProviderView): Draft {
  const publicConfig = provider.public_config ?? {}
  const draft: Draft = {}
  for (const spec of provider.config_schema) {
    if (spec.secret) {
      draft[spec.key] = ''
      continue
    }
    const value = publicConfig[spec.key] ?? spec.default
    if (spec.field_type === 'boolean') draft[spec.key] = value === true
    else if (spec.field_type === 'integer')
      draft[spec.key] = value === null || value === undefined ? '' : String(value)
    else
      draft[spec.key] =
        typeof value === 'string'
          ? value
          : value === null || value === undefined
            ? ''
            : String(value)
  }
  return draft
}

/** 只提交声明字段；空密钥表示保留旧密文，不进入补丁。 */
function buildPatch(provider: ProviderView, draft: Draft): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  for (const spec of provider.config_schema) {
    const value = draft[spec.key]
    if (spec.secret) {
      if (typeof value === 'string' && value.trim()) patch[spec.key] = value
      continue
    }
    if (spec.field_type === 'boolean') {
      patch[spec.key] = value === true
      continue
    }
    if (spec.field_type === 'integer') {
      if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value)
        if (Number.isSafeInteger(parsed)) patch[spec.key] = parsed
      }
      continue
    }
    if (typeof value === 'string') patch[spec.key] = value
  }
  return patch
}

function missingRequired(provider: ProviderView, draft: Draft): ConfigFieldSpec[] {
  const secretSaved = provider.public_config?.secret_saved ?? {}
  return provider.config_schema.filter((spec) => {
    if (!spec.required || spec.field_type === 'boolean') return false
    const value = draft[spec.key]
    if (spec.secret) return !secretSaved[spec.key] && !(typeof value === 'string' && value.trim())
    return typeof value !== 'string' || value.trim() === ''
  })
}

export function ProviderConfigDialog({
  provider,
  onClose,
  onSaved,
}: {
  provider: ProviderView
  onClose: () => void
  onSaved: () => void | Promise<void>
}) {
  const [draft, setDraft] = useState<Draft>(() => initialDraft(provider))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmingClear, setConfirmingClear] = useState(false)
  const secretSaved = provider.public_config?.secret_saved ?? {}
  const hasSaved =
    (provider.requires_config && provider.configured) ||
    Object.values(secretSaved).some((saved) => Boolean(saved))
  const change = (key: string, value: string | boolean) =>
    setDraft((prev) => ({ ...prev, [key]: value }))
  const submit = async (patch: Record<string, unknown>) => {
    setBusy(true)
    setError('')
    try {
      await runDataPlaneCommand('connection', {
        command: {
          action: 'update',
          request_id: crypto.randomUUID(),
          expected_revision: provider.revision,
          connection_id: provider.provider_id,
          config: patch,
        },
      })
      await onSaved()
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存未完成')
    } finally {
      setBusy(false)
    }
  }
  const save = () => {
    const missing = missingRequired(provider, draft)
    if (missing.length) {
      setError(`请先填写必填项：${missing.map((spec) => spec.label).join('、')}`)
      return
    }
    for (const spec of provider.config_schema) {
      if (spec.field_type !== 'integer') continue
      const raw = draft[spec.key]
      if (
        typeof raw === 'string' &&
        raw.trim() !== '' &&
        !Number.isSafeInteger(Number(raw.trim()))
      ) {
        setError(`请为「${spec.label}」填写整数`)
        return
      }
    }
    void submit(buildPatch(provider, draft))
  }
  const fieldId = (spec: ConfigFieldSpec) => `data-plane-${provider.provider_id}-${spec.key}`
  return (
    <DetailPanel
      title={`配置凭据 · ${provider.display_name}`}
      close={onClose}
      compact
      footer={
        <div className={css.dialogActions}>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            关闭
          </Button>
          <Button variant="primary" disabled={busy || confirmingClear} onClick={save}>
            {busy ? '正在保存…' : '保存配置'}
          </Button>
        </div>
      }
    >
      <p className={css.note}>
        这里只更新同一账户的凭据，密钥留空会保留原值。换账户请新增连接，再为任务选择来源。更新后请重新核对使用范围。
      </p>
      {provider.config_schema.length === 0 && <p>该数据源当前没有可配置项。</p>}
      {provider.config_schema.map((spec) => (
        <div className={css.field} key={spec.key}>
          <label htmlFor={fieldId(spec)}>
            <span>
              {spec.label}
              {spec.required && <em aria-label="必填"> *</em>}
            </span>
            {spec.secret && secretSaved[spec.key] && (
              <small className={css.savedHint}>已保存密钥（留空保存将保留原密钥）</small>
            )}
            {spec.field_type === 'boolean' ? (
              <input
                id={fieldId(spec)}
                type="checkbox"
                checked={draft[spec.key] === true}
                disabled={busy}
                onChange={(e) => change(spec.key, e.target.checked)}
              />
            ) : spec.field_type === 'select' ? (
              <Select
                appearance="setting"
                id={fieldId(spec)}
                value={String(draft[spec.key] ?? '')}
                disabled={busy}
                onChange={(e) => change(spec.key, e.target.value)}
              >
                {spec.options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </Select>
            ) : spec.secret && spec.field_type === 'string' ? (
              <input
                id={fieldId(spec)}
                type="password"
                autoComplete="new-password"
                maxLength={spec.max_length}
                disabled={busy}
                value={String(draft[spec.key] ?? '')}
                placeholder={
                  secretSaved[spec.key] ? '已保存，留空保持不变' : spec.placeholder || '粘贴密钥'
                }
                onChange={(e) => change(spec.key, e.target.value)}
              />
            ) : (
              <input
                id={fieldId(spec)}
                type={
                  spec.field_type === 'integer'
                    ? 'number'
                    : spec.field_type === 'url'
                      ? 'url'
                      : 'text'
                }
                step={spec.field_type === 'integer' ? 1 : undefined}
                maxLength={spec.max_length}
                disabled={busy}
                value={String(draft[spec.key] ?? '')}
                placeholder={spec.placeholder}
                onChange={(e) => change(spec.key, e.target.value)}
              />
            )}
            {spec.description && <small>{spec.description}</small>}
          </label>
        </div>
      ))}
      {error && (
        <p ref={revealDialogAlert} role="alert">
          {error}
        </p>
      )}
      {hasSaved && (
        <div className={css.dangerZone}>
          {confirmingClear ? (
            <>
              <p role="alert">清除本机凭据后会停用此数据源。此操作无法撤销。</p>
              <div className={css.dialogActions}>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setConfirmingClear(false)
                    void submit({ clear: true })
                  }}
                >
                  确认清除
                </Button>
                <Button variant="ghost" disabled={busy} onClick={() => setConfirmingClear(false)}>
                  取消
                </Button>
              </div>
            </>
          ) : (
            <Button variant="ghost" disabled={busy} onClick={() => setConfirmingClear(true)}>
              清除已保存凭据
            </Button>
          )}
        </div>
      )}
    </DetailPanel>
  )
}
