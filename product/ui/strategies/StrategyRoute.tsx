import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  routeConnectors,
  routeLabels,
  type RouteBox,
  type RouteState,
  type StrategyRouteModel,
} from './strategy-route.js'
import page from '../shared/Page.module.css'
import local from './StrategyRoute.module.css'
import net from './StrategyRouteNetwork.module.css'
const states = Object.keys(routeLabels) as RouteState[]
type Geometry = {
  width: number
  height: number
  boxes: Record<RouteState, RouteBox>
  mobile: boolean
}

export function StrategyRoute({
  model,
  counts,
  totalCount,
  selected,
  onSelect,
  onReset,
}: {
  model?: StrategyRouteModel
  counts?: Partial<Record<RouteState, number>>
  totalCount?: number
  selected?: string
  onSelect?: (state: RouteState) => void
  onReset?: () => void
}) {
  const isRail = Boolean(onSelect)
  const root = useRef<HTMLDivElement>(null)
  const [mobile, setMobile] = useState(false)
  const [geometry, setGeometry] = useState<Geometry>()
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  useLayoutEffect(() => {
    const element = root.current
    if (!element || isRail) return
    const measure = () => {
      const rect = element.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      setMobile(rect.width < 568)
      const boxes = {} as Record<RouteState, RouteBox>
      for (const state of states) {
        const node = element.querySelector<HTMLElement>(`[data-route-node="${state}"]`)!
        const box = node.getBoundingClientRect()
        boxes[state] = {
          x: box.x - rect.x,
          y: box.y - rect.y,
          width: box.width,
          height: box.height,
        }
      }
      const next = {
        width: rect.width,
        height: rect.height,
        boxes,
        mobile: boxes.candidate.y < boxes.tracking.y - 1,
      }
      setGeometry((previous) =>
        JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    element.querySelectorAll('[data-route-node]').forEach((node) => observer.observe(node))
    return () => observer.disconnect()
  }, [isRail, mobile])
  const connectors = !isRail && geometry ? routeConnectors(geometry.boxes, geometry.mobile) : []
  const emphasized = (connector: (typeof connectors)[number], kind: 'pending' | 'applied') => {
    const transition = model?.[kind]
    return (
      transition?.edge === connector.edge && (!connector.from || connector.from === transition.from)
    )
  }
  const renderNode = (state: RouteState) => {
    const current = model?.current === state
    const pending = model?.pending?.to === state
    const isManualStop = current && state === 'stopped' && model?.fact === 'manual-stop'
    const props = {
      className: isRail ? local.filter : net.node,
      'data-route-node': state,
      'data-pending': pending || undefined,
      'data-visited': model?.applied?.from === state || undefined,
    }
    if (onSelect) {
      return (
        <button
          {...props}
          key={state}
          aria-pressed={selected === state}
          onClick={() => onSelect(state)}
        >
          <span className={local.dot} data-state={state} aria-hidden="true" />
          <span>
            {routeLabels[state]}
            {counts ? <span className={local.count}>（{counts[state] ?? 0}）</span> : null}
          </span>
        </button>
      )
    }
    return (
      <div {...props} key={state} aria-current={current ? 'true' : undefined}>
        {current && (
          <span className={net.current}>{isManualStop ? '当前 · 手动停止' : '当前'}</span>
        )}
        {pending && <span className={net.current}>待确认</span>}
        <span>{routeLabels[state]}</span>
      </div>
    )
  }
  const description = (
    <p id={`${id}-description`} className={page.srOnly}>
      完成回测后进入跟踪；跟踪与观察可以经评估降级或升级，两者都可经评估淘汰。手动停止可发生在任意未停止阶段。
      {model?.current ? `当前${routeLabels[model.current]}。` : ''}
      {model?.pending ? `建议变为${routeLabels[model.pending.to]}，待确认。` : ''}
      {model?.fact === 'manual-stop'
        ? '本策略已手动停止，未将其标为评估淘汰。'
        : model?.fact === 'upgraded'
          ? '本策略已升级，仍在跟踪。'
          : ''}
    </p>
  )
  if (isRail) {
    return (
      <div
        className={local.route}
        data-strategy-route
        role="group"
        aria-label="按策略状态筛选路线"
        aria-describedby={`${id}-description`}
      >
        {description}
        <div className={local.railTrack}>
          {onReset && totalCount != null && (
            <>
              <button
                className={local.filter}
                data-reset-filter
                aria-pressed={selected === 'all'}
                onClick={onReset}
              >
                <span>
                  全部<span className={local.count}>（{totalCount}）</span>
                </span>
              </button>
              <span className={local.railDivider} aria-hidden="true" />
            </>
          )}
          {states.map((state, index) => (
            <Fragment key={state}>
              {index === 1 && (
                <svg
                  className={local.railArrow}
                  viewBox="0 0 14 10"
                  width="14"
                  height="10"
                  aria-hidden="true"
                >
                  <path
                    d="M1 5h10m-3.5-3.5L11.5 5l-4 3.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
              {index === 2 && (
                <svg
                  className={local.railArrow}
                  viewBox="0 0 16 12"
                  width="16"
                  height="12"
                  aria-hidden="true"
                >
                  <path
                    d="M2 4h11m-2.5-2.5L13 4l-2.5 2.5M14 8H3m2.5-2.5L3 8l2.5 2.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
              {index === 3 && <span className={local.railDivider} aria-hidden="true" />}
              {renderNode(state)}
            </Fragment>
          ))}
        </div>
      </div>
    )
  }
  return (
    <div className={net.networkCard} data-fact={model?.fact}>
      <div
        ref={root}
        className={`${local.route} ${net.network}`}
        data-mobile={mobile || undefined}
        data-strategy-route
        role="group"
        aria-label="策略状态迁移路线"
        aria-describedby={`${id}-description`}
      >
        {description}
        {geometry && (
          <svg
            className={net.connectors}
            width={geometry.width}
            height={geometry.height}
            aria-hidden="true"
          >
            <defs>
              {(['base', 'pending', 'applied'] as const).map((tone) => (
                <marker
                  key={tone}
                  id={`${id}-${tone}`}
                  viewBox="0 0 8 8"
                  refX="7"
                  refY="4"
                  markerWidth="6.5"
                  markerHeight="6.5"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 0 L 8 4 L 0 8 Z" className={net[tone]} />
                </marker>
              ))}
            </defs>
            {connectors.map((connector) => (
              <path
                key={connector.id}
                d={connector.path}
                className={net.line}
                markerEnd={`url(#${id}-base)`}
              />
            ))}
            {(['applied', 'pending'] as const).map((kind) =>
              connectors
                .filter((connector) => emphasized(connector, kind))
                .map((connector) => (
                  <path
                    key={`${kind}-${connector.id}`}
                    d={connector.path}
                    className={`${net.line} ${net[kind]}`}
                    data-route-edge={connector.edge}
                    data-route-evidence={kind}
                    markerEnd={`url(#${id}-${kind})`}
                  />
                )),
            )}
            {connectors
              .filter((connector) => connector.label)
              .map((connector) => (
                <text
                  key={`${connector.id}-label`}
                  x={connector.labelX}
                  y={connector.labelY}
                  textAnchor={geometry.mobile && connector.edge === 'backtest' ? 'start' : 'middle'}
                >
                  {connector.label}
                </text>
              ))}
          </svg>
        )}
        {states.map(renderNode)}
      </div>
      {(model?.pending || model?.applied) && (
        <div className={net.legend} data-route-legend aria-hidden="true">
          {model?.applied && (
            <span className={net.legendItem}>
              <i className={`${net.legendLine} ${net.legendApplied}`} />
              已生效
            </span>
          )}
          {model?.pending && (
            <span className={net.legendItem}>
              <i className={`${net.legendLine} ${net.legendPending}`} />
              待确认
            </span>
          )}
          <span className={net.legendItem}>
            <i className={`${net.legendLine} ${net.legendBase}`} />
            可能路径
          </span>
        </div>
      )}
    </div>
  )
}
