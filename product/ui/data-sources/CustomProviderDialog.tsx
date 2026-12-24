import { Select } from '../shared/Select.js'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useId, useState, type FormEvent } from 'react'
import { DetailPanel, revealDialogAlert } from '../DetailPanel.js'
import {
  adjustmentLabels,
  assetClassLabels,
  capabilityLabels,
  runDataPlaneCommand,
} from './model.js'
import css from './DataPlane.module.css'

const customCapabilities = Object.fromEntries(
  Object.entries(capabilityLabels).filter(
    ([key]) => !['intraday_ohlcv', 'sector_membership'].includes(key),
  ),
)
const standardFields = ['date', 'open', 'high', 'low', 'close', 'volume']
const authLabels = {
  none: '无认证',
  bearer: 'Bearer Token',
  header: '自定义 Header',
  query: '查询参数',
}

export function CustomProviderDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void
  onCreated: (displayName: string, requiresAuth: boolean) => void | Promise<void>
}) {
  const [draft, setDraft] = useState({
    display_name: '',
    provider_id: '',
    endpoint_url: '',
    method: 'GET',
    auth_type: 'none',
    auth_name: 'X-API-Key',
    records_path: '',
    health_path: '',
    query: '',
    priority: '60',
    description: '',
  })
  const [local, setLocal] = useState(false)
  const [capabilities, setCapabilities] = useState(['daily_ohlcv'])
  const [assets, setAssets] = useState(['a_share'])
  const [adjustments, setAdjustments] = useState(['none'])
  const [fields, setFields] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const change = (key: keyof typeof draft, value: string) =>
    setDraft((prev) => ({ ...prev, [key]: value }))
  const input = (
    key: keyof typeof draft,
    label: string,
    placeholder = '',
    required = false,
    maxLength?: number,
  ) => (
    <label className={css.field}>
      <span>
        {label}
        {required ? ' *' : ''}
      </span>
      <input
        value={draft[key]}
        onChange={(e) => change(key, e.target.value)}
        placeholder={placeholder}
        required={required}
        maxLength={maxLength}
        type={key === 'endpoint_url' ? 'url' : 'text'}
        pattern={key === 'provider_id' ? '[a-z][a-z0-9_.-]{1,63}' : undefined}
      />
    </label>
  )
  const choices = (
    title: string,
    labels: Record<string, string>,
    selected: string[],
    update: (value: string[]) => void,
  ) => (
    <fieldset>
      <legend>{title}</legend>
      <div className={css.actions}>
        {Object.entries(labels).map(([key, label]) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={selected.includes(key)}
              onChange={(e) =>
                update(
                  e.target.checked ? [...selected, key] : selected.filter((item) => item !== key),
                )
              }
            />{' '}
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  )
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    if (
      !capabilities.length ||
      !assets.length ||
      (capabilities.includes('daily_ohlcv') && !adjustments.length)
    ) {
      setError('请选择支持能力、资产类别；日线行情还需选择复权口径。')
      return
    }
    const queryParams: Record<string, string> = {}
    for (const line of draft.query.split('\n').filter((line) => line.trim())) {
      const index = line.indexOf('=')
      if (index < 1 || !line.slice(0, index).trim()) {
        setError('查询参数请每行填写 key=value。')
        return
      }
      queryParams[line.slice(0, index).trim()] = line.slice(index + 1).trim()
    }
    const fieldMap: Record<string, string> = {}
    for (const field of standardFields) {
      const source = fields[field]?.trim()
      if (source && source !== field) {
        if (Object.hasOwn(fieldMap, source)) {
          setError('不同标准字段不能使用相同的源接口字段名。')
          return
        }
        fieldMap[source] = field
      }
    }
    setBusy(true)
    try {
      await runDataPlaneCommand('register_custom', {
        spec: {
          provider_kind: 'http_custom',
          provider_id: draft.provider_id.trim(),
          display_name: draft.display_name.trim(),
          endpoint_url: draft.endpoint_url.trim(),
          priority: Number(draft.priority),
          description: draft.description.trim(),
          custom_spec: {
            capabilities,
            asset_classes: assets,
            adjustments,
            records_path: draft.records_path.trim(),
            field_map: fieldMap,
            transport: {
              method: draft.method,
              auth_type: draft.auth_type,
              ...(['header', 'query'].includes(draft.auth_type)
                ? { auth_name: draft.auth_name.trim() }
                : {}),
              query_params: queryParams,
              health_path: draft.health_path.trim(),
              timeout_sec: 10,
              allow_local_network: local,
            },
          },
        },
      })
      await onCreated(draft.display_name.trim(), draft.auth_type !== 'none')
      onClose()
    } catch (e) {
      setError(`添加失败：${e instanceof Error ? e.message : '请检查接口声明后重试。'}`)
    } finally {
      setBusy(false)
    }
  }
  const formId = useId()
  return (
    <DetailPanel
      title="添加自定义 HTTP 数据源"
      close={onClose}
      compact
      footer={
        <div className={css.dialogActions}>
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" form={formId} variant="primary" disabled={busy}>
            {busy ? '正在添加…' : '添加数据源'}
          </Button>
        </div>
      }
    >
      <p className={css.note}>使用返回 JSON 的 HTTP 接口。如需密钥，创建后在「配置凭据」中填写。</p>
      <form className={css.customForm} id={formId} onSubmit={(event) => void submit(event)}>
        <fieldset disabled={busy}>
          <legend>接口与认证</legend>
          {input('display_name', '展示名称', '本地行情接口', true, 60)}
          {input('provider_id', '数据源标识', 'my_http_bars', true, 64)}
          {input('endpoint_url', '接口地址', 'https://example.com/bars', true)}
          <label>
            <input type="checkbox" checked={local} onChange={(e) => setLocal(e.target.checked)} />{' '}
            允许本机/内网地址（http://127.0.0.1 等，元数据地址始终禁止）
          </label>
          <label className={css.field}>
            <span>请求方法</span>
            <Select
              appearance="setting"
              aria-label="请求方法"
              disabled={busy}
              value={draft.method}
              onChange={(e) => change('method', e.target.value)}
            >
              <option>GET</option>
              <option>POST</option>
            </Select>
          </label>
          <label className={css.field}>
            <span>认证方式</span>
            <Select
              appearance="setting"
              aria-label="认证方式"
              disabled={busy}
              value={draft.auth_type}
              onChange={(e) => {
                setDraft((prev) => ({
                  ...prev,
                  auth_type: e.target.value,
                  auth_name: e.target.value === 'query' ? 'token' : 'X-API-Key',
                }))
              }}
            >
              {Object.entries(authLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </Select>
          </label>
          {['header', 'query'].includes(draft.auth_type) &&
            input('auth_name', '认证字段名', '', true)}
        </fieldset>
        <fieldset disabled={busy}>
          <legend>数据声明</legend>
          {choices('支持能力', customCapabilities, capabilities, setCapabilities)}
          {choices('资产类别', assetClassLabels, assets, setAssets)}
          {choices('复权口径', adjustmentLabels, adjustments, setAdjustments)}
          {input('records_path', '数据数组路径（可选）', 'data.items')}
          {input('health_path', '健康探针相对路径（可选）', '/health')}
          <fieldset>
            <legend>字段映射：填写源接口字段名，留空表示与标准名一致</legend>
            {standardFields.map((field) => (
              <label className={css.field} key={field}>
                <span>{field} 的源接口字段名</span>
                <input
                  placeholder={field}
                  value={fields[field] ?? ''}
                  onChange={(e) => setFields((prev) => ({ ...prev, [field]: e.target.value }))}
                />
              </label>
            ))}
          </fieldset>
          <label className={css.field}>
            <span>查询参数模板（可选，每行 key=value）</span>
            <textarea
              rows={4}
              value={draft.query}
              placeholder={'symbol={symbol}\nstart_date={start_date}\nend_date={end_date}'}
              onChange={(e) => change('query', e.target.value)}
            />
          </label>
          <label className={css.field}>
            <span>优先级</span>
            <input
              type="number"
              min={1}
              max={1000}
              step={1}
              required
              value={draft.priority}
              onChange={(e) => change('priority', e.target.value)}
            />
          </label>
          {input('description', '简介（可选）', '', false, 200)}
        </fieldset>
        {error && (
          <p ref={revealDialogAlert} role="alert">
            {error}
          </p>
        )}
      </form>
    </DetailPanel>
  )
}
