import { Select } from '../shared/Select.js'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useId, useRef, useState } from 'react'
import { DetailPanel } from '../DetailPanel.js'
import {
  connectionCommand,
  DataPlaneError,
  forConnection,
  reasonLabels,
  targetLabel,
  type Connection,
  type Coverage,
  type DataPlaneState,
} from './model.js'
import css from './DataPlane.module.css'

export type Editor = {
  close: () => void
  saved: (message: string, id: string) => void | Promise<void>
}

export function useSubmit(props: Editor) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Error>()
  const submit = async (command: Record<string, unknown>, message: string) => {
    if (busy) return
    setBusy(true)
    setFailure(undefined)
    try {
      const { result } = await connectionCommand(command)
      await props.saved(message, result.connection_id)
      props.close()
    } catch (err) {
      setFailure(err instanceof Error ? err : new Error('设置未保存，请核对后重试'))
    } finally {
      setBusy(false)
    }
  }
  return {
    busy,
    submit,
    error: failure?.message,
    conflict: failure instanceof DataPlaneError && failure.status === 409,
    unconfirmed: !!failure && (!(failure instanceof DataPlaneError) || failure.status >= 500),
    clearError: () => setFailure(undefined),
  }
}

export function AccountDialog(
  props: Editor & {
    accounts: Connection[]
    current?: Connection
    refresh: () => Promise<DataPlaneState | undefined>
  },
) {
  const options = props.accounts.filter(
    (c) =>
      c.connection_id === c.adapter_id &&
      ['builtin', 'http_custom'].includes(c.provider_kind) &&
      c.adapter_id !== 'directory',
  )
  const [c, setCurrent] = useState(props.current)
  const [adapter, setAdapter] = useState(
    c?.adapter_id ?? options.find((c) => c.requires_config)?.adapter_id ?? options[0]?.adapter_id,
  )
  const [name, setName] = useState(c?.display_name ?? '')
  const [priority, setPriority] = useState(String(c?.priority ?? 60))
  const { busy, error, submit, conflict, unconfirmed, clearError } = useSubmit(props)
  const [reloadError, setReloadError] = useState('')
  const [reading, setReading] = useState(false)
  const unchanged = c && name.trim() === c.display_name && Number(priority) === c.priority
  const canSave = !busy && !reading && !!name.trim() && !unchanged && !(c && conflict)
  let warning = error
  if (c && conflict)
    warning = reloadError || '这条连接已在别处更新。载入最新设置会替换当前输入，请核对后再保存。'
  if (!c && unconfirmed) warning = '未收到添加结果。请在当前窗口保留原内容重试，避免重复添加。'
  // Keep only this dialog's last submitted account draft, never credentials.
  const attempt = useRef<{ form: string; id: string }>()
  async function reload() {
    setReading(true)
    try {
      const latest = await props.refresh()
      const account = latest?.connections.find((item) => item.connection_id === c?.connection_id)
      if (!account) {
        setReloadError(latest ? '这条连接已移除，请取消编辑。' : '暂时无法载入最新设置，请重试。')
        return
      }
      setCurrent(account)
      setName(account.display_name)
      setPriority(String(account.priority))
      setReloadError('')
      clearError()
    } finally {
      setReading(false)
    }
  }
  const formId = useId()
  return (
    <DetailPanel
      title={c ? '编辑连接' : '新增连接'}
      close={props.close}
      compact
      footer={
        <div className={css.dialogActions}>
          <Button type="button" variant="ghost" disabled={busy} onClick={props.close}>
            取消
          </Button>
          {c && conflict ? (
            <Button
              type="button"
              variant="primary"
              disabled={reading}
              onClick={() => void reload()}
            >
              {reading ? '正在载入…' : '载入最新设置'}
            </Button>
          ) : (
            <Button type="submit" form={formId} variant="primary" disabled={!canSave}>
              {busy ? '正在保存…' : c ? '保存设置' : '添加连接'}
            </Button>
          )}
        </div>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault()
          if (!canSave) return
          const values = { name: name.trim(), priority: Number(priority) }
          if (c) {
            void submit(forConnection(c, values), '已更新连接')
            return
          }
          const command = { action: 'add', adapter_id: adapter, ...values }
          const form = JSON.stringify(command)
          if (attempt.current?.form !== form) attempt.current = { form, id: crypto.randomUUID() }
          void submit(
            { ...command, request_id: attempt.current.id },
            '连接已添加。核对使用范围和凭据后即可启用。',
          )
        }}
      >
        {!c && (
          <>
            <p className={css.note}>
              同一个数据源可以添加多个账户。新连接默认停用，凭据和使用范围单独保存。
            </p>
            <label className={css.field}>
              数据源
              <Select
                appearance="setting"
                aria-label="数据源"
                disabled={busy}
                value={adapter}
                onChange={(e) => setAdapter(e.target.value)}
              >
                {options.map((c) => (
                  <option key={c.adapter_id} value={c.adapter_id}>
                    {c.display_name}
                  </option>
                ))}
              </Select>
            </label>
          </>
        )}
        <label className={css.field}>
          连接名称
          <input
            required
            disabled={busy || reading}
            readOnly={!!c && conflict}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
            placeholder="例如 个人研究账户"
          />
        </label>
        <label className={css.field}>
          优先级
          <input
            required
            disabled={busy || reading}
            readOnly={!!c && conflict}
            type="number"
            min="1"
            max="1000"
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
          />
          <small>数字越小越优先。已指定的市场和资料类型按各自偏好执行。</small>
        </label>
        {warning && <p role="alert">{warning}</p>}
      </form>
    </DetailPanel>
  )
}

export function VerifyDialog(props: Editor & { account: Connection; selected?: Coverage }) {
  const c = props.account
  const [target, setTarget] = useState(
    props.selected?.sample_id ??
      c.coverage.find((t) => t.test_state === 'allow')?.sample_id ??
      c.coverage[0]?.sample_id,
  )
  const t = c.coverage.find((row) => row.sample_id === target)
  const [requestId, setId] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function verify() {
    if (!t || t.test_state !== 'allow') return
    setBusy(true)
    try {
      const { sample_id, upstream, market, capability } = t
      const { result } = await connectionCommand(
        forConnection(c, {
          action: 'verify',
          request_id: requestId,
          market,
          capability,
          upstream,
          sample_id,
        }),
      )
      const text =
        result.status === 'verified'
          ? '样本已验证，共 ' + result.count + ' 条记录'
          : result.status === 'unknown'
            ? '上一次检测尚无确定结果，请刷新核对'
            : (reasonLabels[result.status] ?? '本次检测未完成')
      await props.saved(targetLabel(t) + ' · ' + text, c.connection_id)
      props.close()
    } catch (err) {
      setError(err instanceof Error ? err.message : '请刷新核对检测结果')
    } finally {
      setBusy(false)
    }
  }
  return (
    <DetailPanel
      title={'测试连接 · ' + c.display_name}
      close={props.close}
      compact
      footer={
        <div className={css.dialogActions}>
          <Button variant="ghost" onClick={props.close} disabled={busy}>
            取消
          </Button>
          <Button
            variant="primary"
            disabled={busy || t?.test_state !== 'allow'}
            onClick={() => void verify()}
          >
            {busy ? '正在检测…' : '确认检测'}
          </Button>
        </div>
      }
    >
      <label className={css.field}>
        选择检测样本
        <Select
          appearance="setting"
          aria-label="选择检测样本"
          disabled={busy}
          value={target}
          onChange={(event) => {
            setTarget(event.target.value)
            setId(crypto.randomUUID())
            setError('')
          }}
        >
          {c.coverage.map((t) => (
            <option key={t.sample_id} value={t.sample_id}>
              {targetLabel(t)}
            </option>
          ))}
        </Select>
      </label>
      {t?.sample && <p>本次查询 {t.sample}。只访问所选来源，可能产生分页请求并消耗账户额度。</p>}
      {t && t.test_state !== 'allow' && (
        <p role="status" className={css.warn}>
          {reasonLabels[t.test_state] ?? '暂时无法检测'}
          {['unknown', 'deny'].includes(t.test_state) &&
            '。请在「使用范围 → 高级设置」核对连接检测和样本核验权限。'}
        </p>
      )}
      <p className={css.note}>仅保存检测状态和样本范围。检测成功不会自动扩大使用权限。</p>
      {error && <p role="alert">{error}</p>}
    </DetailPanel>
  )
}
