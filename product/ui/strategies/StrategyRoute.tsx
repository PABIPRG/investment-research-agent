import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  routeConnectors,
  routeLabels,
  type RouteBox,
  type RouteState,
  type StrategyRouteModel,
} from './strategy-route.js'
import local from './StrategyRoute.module.css'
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
  selected,
  onSelect,
}: {
  model?: StrategyRouteModel
  counts?: Partial<Record<RouteState, number>>
  selected?: string
  onSelect?: (state: RouteState) => void
}) {
  const isRail = Boolean(onSelect)
  const root = useRef<HTMLDivElement>(null)
  const [mobile, setMobile] = useState(false)
  const [geometry, setGeometry] = useState<Geometry>()
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  useLayoutEffect(() => {
    const element = root.current
    if (!element) return
    const measure = () => {
      const rect = element.getBoundingClientRect()
      setMobile(rect.width < 568)
      if (isRail) return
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
    if (!isRail) {
      element.querySelectorAll('[data-route-node]').forEach((node) => observer.observe(node))
    }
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
    const props = {
      className: local.node,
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
        {current && <span className={local.current}>当前</span>}
        {pending && <span className={local.current}>待确认</span>}
        <span>{routeLabels[state]}</span>
      </div>
    )
  }
  const description = (
    <p id={`${id}-description`} className={local.srOnly}>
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
        ref={root}
        className={`${local.route} ${local.rail}`}
        data-mobile={mobile || undefined}
        data-strategy-route
        role="group"
        aria-label="按策略状态筛选路线"
        aria-describedby={`${id}-description`}
      >
        {description}
        <div className={local.railTrack}>
          {states.map((state, index) => (
            <Fragment key={state}>
              {index > 0 && (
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
              {renderNode(state)}
            </Fragment>
          ))}
        </div>
      </div>
    )
  }
  return (
    <div className={local.networkCard}>
      <div
        ref={root}
        className={`${local.route} ${local.network}`}
        data-mobile={mobile || undefined}
        data-strategy-route
        role="group"
        aria-label="策略状态迁移路线"
        aria-describedby={`${id}-description`}
      >
        {description}
        {geometry && (
          <svg
            className={local.connectors}
            width={geometry.width}
            height={geometry.height}
            aria-hidden="true"
          >
            <defs>
              {['base', 'pending', 'applied'].map((tone) => (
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
                  <path d="M 0 0 L 8 4 L 0 8 Z" className={local[tone]} />
                </marker>
              ))}
            </defs>
            {connectors.map((connector) => (
              <path
                key={connector.id}
                d={connector.path}
                className={local.line}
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
                    className={`${local.line} ${local[kind]}`}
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
                  textAnchor={
                    geometry.mobile && ['backtest', 'retire-end'].includes(connector.id)
                      ? 'start'
                      : 'middle'
                  }
                >
                  {connector.label}
                </text>
              ))}
          </svg>
        )}
        {states.map(renderNode)}
      </div>
      <div className={local.legend} data-route-legend aria-hidden="true">
        <span className={local.legendItem}>
          <i className={`${local.legendLine} ${local.legendApplied}`} />
          已发生迁移
        </span>
        <span className={local.legendItem}>
          <i className={`${local.legendLine} ${local.legendPending}`} />
          待确认调整
        </span>
        <span className={local.legendItem}>
          <i className={`${local.legendLine} ${local.legendBase}`} />
          可能路径
        </span>
      </div>
    </div>
  )
}
