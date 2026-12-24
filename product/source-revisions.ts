/** Settings and chat use the same finite list of price and screening inputs. */
export const revisionFields: Record<string, string> = {
  volume: '成交量',
  close: '收盘价',
  open: '开盘价',
  high: '最高价',
  low: '最低价',
  amount: '成交额',
  price: '快照价格',
  previous_close: '昨收价',
  volume_ratio: '量比',
  pct_change: '涨跌幅',
  turnover: '换手率',
}

export type RevisionResult = {
  total: number
  used: number
  possible: number
  incomplete: boolean
  page: number
  more: boolean
  items: {
    kind: string
    id: string
    name?: string
    status: 'used' | 'possible'
    last_used: string
    roles: string[]
    versions: string[]
    version_count: number
  }[]
}

const count = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0
const roles = new Set(['value', 'calculation', 'filter', 'trigger', 'verification'])

/** Reject partial receipts before rendering a count. Chat uses only these typed fields. */
export function revisionResult(data: any, page: number, includeNames = false): RevisionResult {
  const invalid = () => Error('历史依据返回不完整，请稍后重试。')
  if (
    !Array.isArray(data?.items) ||
    !count(data.used) ||
    !count(data.possible) ||
    data.total !== data.used + data.possible ||
    data.page !== page ||
    data.items.length !== Math.max(0, Math.min(20, data.total - (page - 1) * 20)) ||
    data.more !== page * 20 < data.total ||
    typeof data.incomplete !== 'boolean'
  )
    throw invalid()
  const items = data.items.map((row: any) => {
    if (
      typeof row?.kind !== 'string' ||
      !/^[a-z_]{1,40}$/.test(row.kind) ||
      typeof row.id !== 'string' ||
      !/^[a-zA-Z0-9_.:-]{1,256}$/.test(row.id) ||
      !['used', 'possible'].includes(row.status) ||
      !Array.isArray(row.roles) ||
      !row.roles.length ||
      !row.roles.every((v: unknown) => typeof v === 'string' && roles.has(v)) ||
      !Array.isArray(row.versions) ||
      !row.versions.every((v: unknown) => typeof v === 'string' && /^[a-f0-9]{16}$/.test(v)) ||
      !count(row.version_count) ||
      row.versions.length !== Math.min(row.version_count, 10) ||
      typeof row.last_used !== 'string' ||
      !Number.isFinite(Date.parse(row.last_used))
    )
      throw invalid()
    const { kind, id, status, roles: uses, last_used, versions, version_count } = row
    return {
      kind,
      id,
      status,
      roles: uses,
      last_used,
      versions,
      version_count,
      ...(includeNames && typeof row.name === 'string' ? { name: row.name } : {}),
    }
  })
  const { total, used, possible, incomplete, more } = data
  return { total, used, possible, incomplete, more, page, items }
}
