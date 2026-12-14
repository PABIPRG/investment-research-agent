import { useId, useLayoutEffect, useRef, useState } from 'react'
import { pct, type StrategyShadowState } from './model.js'
import local from './StrategyDetails.module.css'

const H = 120
const padL = 54
const padR = 12
const padT = 16
const padB = 18

export function StrategyTrend({ shadow }: { shadow?: StrategyShadowState }) {
  const [hoverDate, setHoverDate] = useState<string>()
  const [plotWidth, setPlotWidth] = useState(540)
  const plotRef = useRef<HTMLDivElement>(null)
  const gradId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const history = shadow?.history?.filter((p) => Number.isFinite(p.nav) && p.nav > 0) ?? []
  useLayoutEffect(() => {
    const el = plotRef.current
    if (!el) return
    const update = () => {
      const next = Math.max(220, Math.round(el.getBoundingClientRect().width))
      setPlotWidth((prev) => (prev === next ? prev : next))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [history.length])
  if (history.length < 2) return null
  const points = history.map((p) => ({ ...p, value: (p.nav - 1) * 100 }))
  const hover = points.findIndex((point) => point.date === hoverDate)
  const min = Math.min(0, ...points.map((p) => p.value))
  const max = Math.max(0, ...points.map((p) => p.value))
  const range = max - min || 1
  const innerW = Math.max(80, plotWidth - padL - padR)
  const innerH = H - padT - padB
  const x = (i: number) => padL + (i / (points.length - 1)) * innerW
  const y = (v: number) => padT + innerH - ((v - min) / range) * innerH
  const linePath = points
    .map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`)
    .join(' ')
  const areaPath = `${linePath} L${x(points.length - 1).toFixed(1)},${(padT + innerH).toFixed(1)} L${padL},${(padT + innerH).toFixed(1)} Z`
  const ticks = [...new Set([min, (min + max) / 2, max])]
  return (
    <figure className={local.trend}>
      <figcaption>
        模拟累计收益 ·{' '}
        {hover < 0
          ? pct(points.at(-1)!.value, true)
          : `${points[hover].date} · ${pct(points[hover].value, true)}`}
      </figcaption>
      <div ref={plotRef} className={local.chartPlot}>
        <svg
          viewBox={`0 0 ${plotWidth} ${H}`}
          width="100%"
          height={H}
          onPointerMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            if (!rect.width) return
            const svgX = ((event.clientX - rect.left) / rect.width) * plotWidth
            const index = Math.round(((svgX - padL) / innerW) * (points.length - 1))
            setHoverDate(points[Math.max(0, Math.min(points.length - 1, index))].date)
          }}
          onPointerLeave={() => setHoverDate(undefined)}
          role="img"
          aria-label={`${points[0].date} 至 ${points.at(-1)!.date}，模拟累计收益 ${pct(points.at(-1)!.value, true)}`}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--hh-accent)" stopOpacity="0.18" />
              <stop offset="100%" stopColor="var(--hh-accent)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {ticks.map((tick, index) => (
            <g key={index}>
              <line
                x1={padL}
                x2={plotWidth - padR}
                y1={y(tick)}
                y2={y(tick)}
                stroke="var(--hh-line)"
                strokeDasharray="3 4"
              />
              <text
                x={padL - 6}
                y={y(tick) + 4}
                textAnchor="end"
                fill="var(--hh-muted)"
                fontSize="11"
              >
                {pct(tick, true)}
              </text>
            </g>
          ))}
          <line x1={padL} y1={padT} x2={padL} y2={padT + innerH} stroke="var(--hh-line)" />
          <line
            x1={padL}
            x2={plotWidth - padR}
            y1={padT + innerH}
            y2={padT + innerH}
            stroke="var(--hh-line)"
          />
          <line x1={padL} x2={plotWidth - padR} y1={y(0)} y2={y(0)} stroke="var(--hh-line)" />
          <path d={areaPath} fill={`url(#${gradId})`} />
          <path d={linePath} fill="none" stroke="var(--hh-accent)" strokeWidth="2" />
          {hover >= 0 && (
            <>
              <line
                x1={x(hover)}
                x2={x(hover)}
                y1={padT}
                y2={padT + innerH}
                stroke="var(--hh-accent)"
                strokeOpacity="0.35"
                strokeDasharray="3 3"
              />
              <circle
                cx={x(hover)}
                cy={y(points[hover].value)}
                r="4"
                fill="var(--hh-accent)"
                stroke="var(--hh-surface)"
                strokeWidth="1.5"
              />
            </>
          )}
        </svg>
      </div>
      <div className={local.chartDates}>
        <span>{points[0].date}</span>
        <span>{points.at(-1)!.date}</span>
      </div>
      <details>
        <summary>查看每日收益</summary>
        <table>
          <thead>
            <tr>
              <th>日期</th>
              <th>累计收益（%）</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.date}>
                <td>{p.date}</td>
                <td>{pct(p.value, true)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  )
}
