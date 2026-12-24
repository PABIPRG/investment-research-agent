import { Fragment, useId } from 'react'
import { routeLabels, routeTransitions, type RouteState } from './strategy-route.js'
import page from '../shared/Page.module.css'
import local from './StrategyRoute.module.css'
import net from './StrategyRouteNetwork.module.css'
const states = Object.keys(routeLabels) as RouteState[]
export function StrategyRoute({
  current,
  evolved,
  counts,
  totalCount,
  selected,
  onSelect,
  onReset,
}: {
  current?: RouteState
  evolved?: boolean
  counts?: Partial<Record<RouteState, number>>
  totalCount?: number
  selected?: string
  onSelect?: (state: RouteState) => void
  onReset?: () => void
}) {
  const id = useId()
  const description = (
    <p id={`${id}-description`} className={page.srOnly}>
      完成回测后开始跟踪，跟踪期间持续进化。淘汰或手动停止后结束跟踪。
      {current ? `当前${routeLabels[current]}。` : ''}
    </p>
  )
  if (onSelect) {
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
              <button
                className={local.filter}
                data-route-node={state}
                aria-pressed={selected === state}
                onClick={() => onSelect(state)}
              >
                <span className={local.dot} data-state={state} aria-hidden="true" />
                <span>
                  {routeLabels[state]}
                  {counts && <span className={local.count}>（{counts[state] ?? 0}）</span>}
                </span>
              </button>
            </Fragment>
          ))}
        </div>
      </div>
    )
  }
  return (
    <div
      className={`${local.route} ${net.networkCard}`}
      data-strategy-route
      role="group"
      aria-label="策略状态"
      aria-describedby={`${id}-description`}
    >
      {description}
      <div className={net.network}>
        {states.map((state, index) => (
          <Fragment key={state}>
            {index > 0 && (
              <div className={net.connection} data-route-edge={index === 1 ? 'backtest' : 'stop'}>
                <span>
                  {index === 1 ? (
                    routeTransitions.backtest
                  ) : (
                    <>
                      {routeTransitions.stop.slice(0, 3)}
                      <wbr />
                      {routeTransitions.stop.slice(3)}
                    </>
                  )}
                </span>
              </div>
            )}
            <div className={net.slot}>
              {state === 'tracking' && (
                <div
                  className={net.loop}
                  data-route-edge="evolution"
                  data-evolved={(evolved && current === state) || undefined}
                >
                  <span>{routeTransitions.evolution}</span>
                  <svg viewBox="0 0 78 47" aria-hidden="true">
                    <path
                      d="M17 46 C-7 20 13 2 39 2 C65 2 83 21 63 42"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                    />
                    <path d="M58 46 L61.4 35.2 L68.5 41.2 Z" fill="currentColor" />
                  </svg>
                </div>
              )}
              <div
                className={net.node}
                data-route-node={state}
                aria-current={current === state || undefined}
              >
                {current === state && <span className={net.current}>当前</span>}
                <span>{routeLabels[state]}</span>
              </div>
            </div>
          </Fragment>
        ))}
      </div>
    </div>
  )
}
