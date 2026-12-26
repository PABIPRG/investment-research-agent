import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { Fragment, useId, useState } from 'react'
import {
  capabilityLabels,
  markets,
  reasonLabels,
  upstreamLabels,
  type Connection,
  type Coverage,
  type DataPlaneState,
} from './model.js'
import { applicable, canGrantChat, coverageCell, type CoverageCell } from './coverage.js'
import { Routing } from './SourceRouting.js'
import { CoveragePanel, type PanelSelection } from './CoveragePanel.js'
import css from './DataPlane.module.css'
import table from './Coverage.module.css'

export type Action = (body: Record<string, unknown>, notice: string) => Promise<void>

type Props = {
  state: DataPlaneState
  busy: boolean
  command: Action
  open: (kind: 'scope' | 'verify' | 'credentials', c: Connection, t: Coverage) => void
  grantChat?: (c: Connection, t: Coverage) => void
}
type Selection = { market: string; capability: string }

function Details({
  cell: { rows, options, route, missing, showRouting },
  market,
  capability,
  busy,
  open,
  grantChat,
  command,
  close,
  state,
}: Props & Selection & { cell: CoverageCell; close: () => void }) {
  const title = markets[market] + ' · ' + capabilityLabels[capability]
  const active = rows.filter((row) => row.included)
  const excluded = rows.filter((row) => !row.included)
  const list = (items: typeof rows) => (
    <ul className={css.list}>
      {items.map((row) => {
        const { account: c, target: t, permission, check } = row
        const offerGrant = grantChat && canGrantChat(row)
        const source = upstreamLabels[t.upstream] ?? t.upstream
        const blocked = state.upstreams.some((row) => row.upstream === t.upstream && !row.enabled)
        const result = check
          ? (reasonLabels[check.status] ?? '未核实')
          : t.sample
            ? '未检测'
            : '暂无检测样本'
        return (
          <li key={t.sample_id} className={css.coverageRow}>
            <div className={css.identity}>
              <div className={css.name}>
                <strong>{c.display_name}</strong>
                <Tag tone={permission.local ? 'neutral' : !c.enabled ? 'quiet' : 'warning'}>
                  {blocked && c.enabled ? '来源已屏蔽' : permission.reason}
                </Tag>
              </div>
              <div className={css.details}>
                <span>实际来源 · {source}</span>
                <span>
                  {capability === 'security_directory'
                    ? t.upstream === 'tencent'
                      ? '仅用于独立搜索框联想'
                      : t.upstream === 'eastmoney'
                        ? '本地匹配基金'
                        : '本地匹配股票'
                    : capability === 'company_universe'
                      ? '用于更新 A 股基础清单'
                      : permission.chat
                        ? '已允许对话处理'
                        : permission.local
                          ? offerGrant
                            ? '仅本地，可核对对话权限'
                            : '仅供本地使用'
                          : '暂不能用于对话'}
                </span>
              </div>
              {c.configured && !c.enabled && (
                <span className={css.note}>可在「我的数据源」启用此连接。</span>
              )}
              {blocked ? (
                <span className={css.note}>
                  可在「我的数据源 → 已屏蔽的来源」解除对{source}的屏蔽。
                </span>
              ) : (
                c.enabled &&
                !t.upstream_enabled && (
                  <span className={css.note}>请在「我的数据源」核对{source}服务。</span>
                )
              )}
            </div>
            <div className={css.tools}>
              <div className={css.actions}>
                {!c.configured && c.config_schema.length > 0 && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => open('credentials', c, t)}
                  >
                    配置凭据
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => open('scope', c, t)}
                >
                  使用范围
                </Button>
                {offerGrant && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => grantChat(c, t)}
                  >
                    核对对话权限
                  </Button>
                )}
                {t.sample && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => open('verify', c, t)}
                  >
                    检测
                  </Button>
                )}
              </div>
              <small title={check?.details.sample}>
                {result}
                {check && ' · ' + new Date(check.checked_at).toLocaleString('zh-CN')}
              </small>
            </div>
          </li>
        )
      })}
    </ul>
  )
  return (
    <section aria-label={title + '的来源'} className={table.detail}>
      <div className={table.head}>
        <h3>{title}</h3>
        <Button variant="ghost" size="sm" onClick={close}>
          收起
        </Button>
      </div>
      {capability === 'issuer_directory' && (
        <p className={css.note}>
          A+H 联读需要核对两地的发行人和证券名录，再按使用范围查公告或财报。仅搜索股票无需开启。
        </p>
      )}
      {capability === 'security_directory' && (
        <p className={css.note}>
          聊天在本地匹配证券名录。仅在独立的证券搜索框中，才会向已启用的来源请求关键词联想。
        </p>
      )}
      {capability === 'company_universe' && (
        <p className={css.note}>
          沪深和北交所一起更新。两地都需允许查询、本地查看和批量查询，并在「高级设置」允许保存明细和保存必要依据。
        </p>
      )}
      {!rows.length && (
        <p className={css.note}>
          目前没有接入{markets[market]}的{capabilityLabels[capability]}来源。
        </p>
      )}
      {missing && <p className={css.warn}>部分已选连接已不可用，请调整取数偏好。</p>}
      {showRouting && (
        <Routing
          key={route?.revision ?? 0}
          {...{ market, capability, options, route, busy, command }}
        />
      )}
      {list(active)}
      {excluded.length > 0 && (
        <details className={css.history}>
          <summary>查看取数偏好以外的来源</summary>
          {list(excluded)}
        </details>
      )}
    </section>
  )
}

export function SourceCoverage({ state, ...actions }: Props) {
  const [selected, select] = useState<PanelSelection>()
  const id = useId()
  return (
    <section aria-label="分市场能力">
      <p className={table.hint}>
        「仅本地」可查阅，不能用于对话。「待设置」需确认使用范围。点选状态查看来源和检测结果。
      </p>
      <table className={table.grid} aria-label="市场覆盖情况">
        <thead>
          <tr>
            <th scope="col">资料类型</th>
            {Object.entries(markets).map(([code, name]) => (
              <th scope="col" key={code}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Object.entries(capabilityLabels).map(([capability, name]) => {
            const active = selected?.capability === capability ? selected : undefined
            const panelId = id + '-' + capability
            const cells = Object.keys(markets).map((market) => ({
              market,
              cell: coverageCell(state, market, capability),
            }))
            return (
              <Fragment key={capability}>
                <tr>
                  <th scope="row">{name}</th>
                  {cells.map(({ market, cell }) => {
                    const expanded = active?.market === market
                    const label = cell.label
                    const tone =
                      label === '未接入'
                        ? 'quiet'
                        : ['允许对话', '允许匹配', '允许更新', '仅本地'].includes(label)
                          ? 'normal'
                          : 'attention'
                    return (
                      <td key={market}>
                        {!applicable(market, capability) &&
                        !cell.rows.length &&
                        !cell.showRouting ? (
                          <span aria-label="不适用">—</span>
                        ) : (
                          <button
                            type="button"
                            aria-label={markets[market] + ' · ' + name}
                            aria-description={label}
                            aria-expanded={expanded}
                            aria-controls={expanded ? panelId : undefined}
                            data-tone={tone}
                            onClick={(event) => {
                              const button = event.currentTarget
                              const panel = button.ownerDocument.getElementById(panelId)
                              select(
                                expanded
                                  ? undefined
                                  : {
                                      market,
                                      capability,
                                      button,
                                      top: button.getBoundingClientRect().top,
                                      from: panel?.getBoundingClientRect().height ?? 0,
                                    },
                              )
                            }}
                          >
                            {label}
                          </button>
                        )}
                      </td>
                    )
                  })}
                </tr>
                <CoveragePanel active={active} id={panelId}>
                  {(market) => (
                    <Details
                      key={market}
                      market={market}
                      capability={capability}
                      state={state}
                      {...actions}
                      grantChat={actions.grantChat}
                      cell={cells.find((r) => r.market === market)!.cell}
                      close={() => {
                        select(undefined)
                        active?.button.focus({ preventScroll: true })
                      }}
                    />
                  )}
                </CoveragePanel>
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </section>
  )
}
