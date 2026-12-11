import { productFetch } from '../transport.js'

/** 策略包参数 schema 与视图模型；与 sidecar manifest v1.0 契约一一对应。 */
export type ParamFieldSchema = {
  type: 'integer' | 'number' | 'boolean' | 'string'
  default?: number | boolean | string
  minimum?: number
  maximum?: number
  enum?: (number | string)[]
  title?: string
}
export type ParamValue = number | boolean | string
export type CrossConstraintOp = 'lt' | 'le' | 'gt' | 'ge' | 'eq' | 'ne'
export type CrossConstraint = {
  op: CrossConstraintOp
  left: string
  right: string
  message: string
}
export type ParamsSchema = {
  type?: 'object'
  additionalProperties?: boolean
  required?: string[]
  properties: Record<string, ParamFieldSchema>
  cross_constraints?: CrossConstraint[]
}
export type StrategyPluginView = {
  package_id: string
  version: string
  tier: string
  trust_level: string
  checksum_sha256?: string | null
  signature?: string | null
  status: string
  installed_at?: string | null
  updated_at?: string | null
  revision?: number
  builtin: boolean
  display_name?: string | null
  summary?: string | null
  author?: { name?: string } | null
  license?: string | null
  risk_tags?: string[]
  data_requirements?: { requires_volume_verified?: boolean; [key: string]: unknown }
  universe_mode?: string | null
  supported_asset_classes?: string[]
  params_schema?: ParamsSchema
}
export type InstallPreviewParam = {
  key: string
  title: string
  type: string
  default?: ParamValue
  minimum?: number
  maximum?: number
  enum?: (number | string)[]
}
export type InstallPreview = {
  package_id: string
  version: string
  display_name: string
  author: { name?: string }
  license: string
  tier: string
  trust_level: string
  checksum_sha256: string
  risk_tags: string[]
  data_requirements: Record<string, unknown>
  params_summary: InstallPreviewParam[]
  disclaimer: string
  summary: string
  summary_text: string
}

export const tierLabels: Record<string, string> = {
  tier1_declarative: 'Tier 1 声明式',
  tier2_python_sandbox: 'Tier 2 沙箱 Python（后续开放）',
  tier3_external: 'Tier 3 外部引擎',
}
export const trustLabels: Record<string, string> = {
  builtin: '官方内置',
  local_manual: '本地手动安装',
  community_verified: '社区核验',
  enterprise_signed: '企业签名',
}
export const pluginStatusLabels: Record<string, string> = {
  installed: '已启用',
  disabled: '已停用',
  quarantined: '已隔离',
  uninstalled: '已卸载',
}

export class StrategyPluginError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message)
  }
}

async function pluginCall<T>(path: string, body?: unknown): Promise<T> {
  const response = await productFetch(`api/huohuo/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  })
  const data = (await response.json().catch(() => undefined)) as
    | { detail?: string; error?: string; code?: string }
    | undefined
  if (!response.ok)
    throw new StrategyPluginError(
      data?.detail || data?.error || '暂时无法完成，请重试。',
      response.status,
      data?.code,
    )
  return data as T
}

export function fetchStrategyPlugins(): Promise<StrategyPluginView[]> {
  return pluginCall<{ plugins: StrategyPluginView[] }>('strategy-plugins').then((data) =>
    Array.isArray(data?.plugins) ? data.plugins : [],
  )
}

export type StrategyPluginCommandOperation =
  | 'preview-install'
  | 'install'
  | 'status'
  | 'uninstall'
  | 'export'

export function runStrategyPluginCommand(
  operation: StrategyPluginCommandOperation,
  payload: Record<string, unknown>,
): Promise<any> {
  return pluginCall('strategy-plugin-command', { operation, ...payload })
}

/** 表单初值：优先 schema 默认值，其次类型合理兜底；不臆造业务含义。 */
export function defaultParamsForSchema(schema?: ParamsSchema | null): Record<string, ParamValue> {
  const values: Record<string, ParamValue> = {}
  for (const [name, prop] of Object.entries(schema?.properties ?? {})) {
    if (prop && 'default' in prop && prop.default !== undefined) {
      values[name] = prop.default
      continue
    }
    if (prop?.type === 'integer' || prop?.type === 'number')
      values[name] = typeof prop?.minimum === 'number' ? prop.minimum : 0
    else if (prop?.type === 'boolean') values[name] = false
    else if (prop?.type === 'string') values[name] = prop?.enum?.length ? prop.enum[0] : ''
  }
  return values
}

const compare = (left: number, right: number, op: CrossConstraintOp): boolean =>
  ({
    lt: left < right,
    le: left <= right,
    gt: left > right,
    ge: left >= right,
    eq: left === right,
    ne: left !== right,
  })[op]

/** 实时跨字段校验：只对两侧都已填写的数值参数判定，返回违规消息列表。 */
export function validateSchemaCrossConstraints(
  schema: ParamsSchema | null | undefined,
  values: Record<string, ParamValue>,
): string[] {
  const errors: string[] = []
  for (const item of schema?.cross_constraints ?? []) {
    const left = values[item.left]
    const right = values[item.right]
    if (typeof left !== 'number' || typeof right !== 'number') continue
    if (!compare(left, right, item.op)) errors.push(item.message)
  }
  return errors
}

/** 单字段类型与边界校验；与 sidecar validate_params 的拒绝口径一致。 */
export function validateSchemaField(
  name: string,
  prop: ParamFieldSchema,
  value: ParamValue | undefined,
): string | null {
  const title = prop.title || name
  if (value === undefined || value === null || value === '') return `请填写${title}`
  if (prop.type === 'integer') {
    if (typeof value !== 'number' || !Number.isInteger(value)) return `${title}必须为整数`
  } else if (prop.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return `${title}必须为有限数值`
  } else if (prop.type === 'boolean') {
    if (typeof value !== 'boolean') return `${title}必须为布尔值`
  } else if (typeof value !== 'string') return `${title}必须为字符串`
  if ((prop.type === 'integer' || prop.type === 'number') && typeof value === 'number') {
    if (typeof prop.minimum === 'number' && value < prop.minimum)
      return `${title}不能小于 ${prop.minimum}`
    if (typeof prop.maximum === 'number' && value > prop.maximum)
      return `${title}不能大于 ${prop.maximum}`
  }
  if (prop.enum && !prop.enum.some((item) => item === value)) return `${title}不在允许的取值范围内`
  return null
}

/** 汇总全部字段与跨字段错误，供表单禁用提交与 role=alert 展示。 */
export function validateParamsSchema(
  schema: ParamsSchema | null | undefined,
  values: Record<string, ParamValue>,
): string[] {
  const errors: string[] = []
  for (const [name, prop] of Object.entries(schema?.properties ?? {})) {
    const error = validateSchemaField(name, prop, values[name])
    if (error) errors.push(error)
  }
  return [...errors, ...validateSchemaCrossConstraints(schema, values)]
}
