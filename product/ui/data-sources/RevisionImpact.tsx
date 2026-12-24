import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useRef, useState } from 'react'
import { revisionFields, revisionResult, type RevisionResult } from '../../source-revisions.js'
import { time } from '../model.js'
import { DatePicker } from '../shared/DatePicker.js'
import { Select } from '../shared/Select.js'
import { request } from './agreement-model.js'
import { DataPlaneError, markets, type Connection } from './model.js'
import css from './Agreements.module.css'
import layout from './Revisions.module.css'

const roles: Record<string, string> = {
  filter: '筛选',
  calculation: '计算',
  value: '取值',
  trigger: '触发',
  verification: '核对',
}
const kinds: Record<string, string> = {
  mandate: '委托',
  delivery: '研究成果',
  tool: '研究资料',
  execution: '研究',
  review: '研究建议',
  backtest: '回测',
  shadow: '模拟跟踪',
  definition: '策略依据',
  decision: '联系判断',
  valuation: '持仓估值',
  source_event: '触发记录',
  universe: '筛选结果',
}

function Results({ result, query }: { result: RevisionResult; query: (page: number) => void }) {
  return (
    <section className={css.stack} aria-label="更正影响结果">
      <div className={css.stack} role="status">
        {result.total ? (
          <p>
            已使用 <strong className={layout.count}>{result.used}</strong> 项
            {result.possible > 0 && (
              <>
                ，可能受影响 <strong className={css.warning}>{result.possible}</strong> 项
              </>
            )}
          </p>
        ) : (
          <p>
            {result.incomplete
              ? '暂时无法确认有哪些记录用过这项数据。'
              : '在这条连接的历史记录中未查到匹配项。'}
          </p>
        )}
        {result.incomplete && (
          <p className={css.warning}>部分依据已缺失或当前无权核对，结果可能不完整。</p>
        )}
        {result.possible > 0 && (
          <p className={css.subtle}>部分旧记录无法核实证券、日期或具体字段，已单独标注。</p>
        )}
      </div>
      {result.total > 0 && (
        <ul className={css.list}>
          {result.items.map((item) => (
            <li className={css.row} key={item.kind + '/' + item.id}>
              <div className={css.line}>
                <strong className={css.grow}>
                  {kinds[item.kind] ?? '关联记录'} · {item.name || item.id.slice(0, 12)}
                </strong>
                <span className={item.status === 'used' ? css.subtle : css.warning}>
                  {item.status === 'used' ? '已使用' : '可能受影响'}
                </span>
              </div>
              <p className={css.subtle}>
                {item.roles.map((r) => roles[r]).join('、')} · {time(item.last_used)}
                {item.name && ' · ' + item.id.slice(0, 12)}
              </p>
              {item.versions.length > 0 && (
                <p className={css.subtle}>
                  资料版本 {item.versions.join('、')}
                  {item.version_count > item.versions.length && ' 等 ' + item.version_count + ' 版'}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {(result.page > 1 || result.more) && (
        <div className={css.footer}>
          <Button
            variant="ghost"
            size="sm"
            disabled={result.page === 1}
            onClick={() => query(result.page - 1)}
          >
            上一页
          </Button>
          <span>第 {result.page} 页</span>
          <Button
            variant="ghost"
            size="sm"
            disabled={!result.more}
            onClick={() => query(result.page + 1)}
          >
            下一页
          </Button>
        </div>
      )}
    </section>
  )
}

export function RevisionImpact({ account }: { account: Connection }) {
  const available = [
    ...new Set(
      account.coverage
        .filter((c) =>
          ['daily_ohlcv', 'quote_snapshot', 'market_scan', 'hk_quote'].includes(c.capability),
        )
        .map((c) => c.market),
    ),
  ]
  const [form, setForm] = useState({
    market: available[0] ?? 'CN',
    symbol: '',
    trade_date: '',
    field: 'volume',
    source_version: '',
  })
  const [error, fail] = useState('')
  const [result, show] = useState<RevisionResult>()
  const [busy, working] = useState(false)
  const serial = useRef(0)
  if (!available.length) return null
  const change = (values: Partial<typeof form>) => {
    // Invalidate even when the user edits a value and then restores it.
    serial.current++
    working(false)
    show(undefined)
    fail('')
    setForm((prev) => ({ ...prev, ...values }))
  }
  const query = async (page: number) => {
    const id = ++serial.current
    show(undefined)
    fail('')
    working(true)
    try {
      const { source_version, ...conditions } = form
      const data = await request<RevisionResult>('revision', {
        connection_id: account.connection_id,
        ...conditions,
        page,
        ...(source_version ? { source_version } : {}),
      })
      if (serial.current === id) show(revisionResult(data, page, true))
    } catch (e) {
      if (serial.current === id)
        fail(e instanceof DataPlaneError ? e.message : '暂时无法读取历史记录，请重新查询。')
    } finally {
      if (serial.current === id) working(false)
    }
  }
  const digits = form.market === 'HKEX' ? 5 : 6
  return (
    <details className={css.explain}>
      <summary>查询行情更正影响</summary>
      <div className={layout.body}>
        <p className={css.subtle}>
          查找哪些委托、研究和报告用过这项数据。只核对本机记录，不会重算或修改原结果。
        </p>
        <form
          className={layout.fields}
          onSubmit={(e) => {
            e.preventDefault()
            void query(1)
          }}
        >
          <label className={css.picker}>
            市场
            <Select
              appearance="setting"
              aria-label="市场"
              value={form.market}
              onChange={(e) => change({ market: e.target.value, symbol: '' })}
            >
              {available.map((key) => (
                <option key={key} value={key}>
                  {markets[key]}
                </option>
              ))}
            </Select>
          </label>
          <label className={css.picker}>
            证券代码
            <input
              inputMode="numeric"
              autoComplete="off"
              required
              pattern={'[0-9]{' + digits + '}'}
              maxLength={digits}
              title={'请填写' + digits + '位证券代码'}
              placeholder={
                digits === 5 ? '例如 00700' : form.market === 'BSE' ? '例如 920185' : '例如 600519'
              }
              value={form.symbol}
              onChange={(e) => change({ symbol: e.target.value.trim() })}
            />
          </label>
          <label className={css.picker}>
            交易日
            <DatePicker
              value={form.trade_date}
              onChange={(trade_date) => change({ trade_date })}
              placeholder="选择交易日"
            />
          </label>
          <label className={css.picker}>
            更正字段
            <Select
              appearance="setting"
              aria-label="更正字段"
              value={form.field}
              onChange={(e) => change({ field: e.target.value })}
            >
              {Object.entries(revisionFields).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </Select>
          </label>
          <div className={layout.last}>
            <label className={css.grow}>
              原资料版本（选填）
              <input
                value={form.source_version}
                placeholder="留空查全部版本"
                maxLength={64}
                autoComplete="off"
                pattern="([a-f0-9]{16}|[a-f0-9]{64})"
                title="请输入交付说明或查询结果中的资料版本"
                onChange={(e) => change({ source_version: e.target.value.trim().toLowerCase() })}
              />
            </label>
            <Button
              variant="outline"
              type="submit"
              disabled={busy || !form.trade_date || !form.symbol}
            >
              {busy ? '正在查询…' : '查询影响'}
            </Button>
          </div>
        </form>
        {error && (
          <p role="alert" className={css.warning}>
            {error}
          </p>
        )}
        {result && <Results result={result} query={query} />}
      </div>
    </details>
  )
}
