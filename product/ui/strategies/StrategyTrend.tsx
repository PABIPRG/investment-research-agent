import { ReturnValue, returnClass } from './ReturnValue.js'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { pct, type StrategyShadowState } from './model.js'
import detailsCss from './StrategyDetails.module.css'
import local from './StrategyOverview.module.css'

const H = 124
const padL = 60
const padR = 14
const padT = 18
const padB = 24

function niceAxis(values: number[]) {
  const rawMin = Math.min(0, ...values)
  const rawMax = Math.max(0, ...values)
  // A strategy can have several valid tracking days before its first trade.
  if (rawMin === rawMax) return { min: -0.1, max: 0.1, ticks: [-0.1, 0, 0.1] }
  const span = Math.max(rawMax - rawMin, 0.5)
  const candidates = [1, 2, 5, 10]
  const mag = 10 ** Math.floor(Math.log10(span / 3))
  let step = mag
  for (const mult of [0.1, 1, 10]) {
    const found = candidates.find((c) => {
      const s = c * mag * mult
      const lo = Math.floor(rawMin / s) * s
      const hi = Math.ceil(rawMax / s) * s
      const count = Math.round((hi - lo) / s)
      return count >= 2 && count <= 4
    })
    if (found) {
      step = found * mag * mult
      break
    }
  }
  const min = Math.floor(rawMin / step) * step
  const max = Math.ceil(rawMax / step) * step
  const count = Math.max(1, Math.round((max - min) / step))
  const ticks = Array.from({ length: count + 1 }, (_, i) => Number((min + i * step).toFixed(6)))
  return { min, max, ticks }
}

function formatTick(v: number) {
  if (Math.abs(v) < 1e-6) return '0%'
  const abs = Math.abs(v)
  const text = Number.isInteger(abs) ? String(abs) : String(Number(abs.toFixed(2)))
  return `${v > 0 ? '+' : '-'}${text}%`
}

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
  const dotIndex = hover >= 0 ? hover : points.length - 1
  const { min, max, ticks } = niceAxis(points.map((p) => p.value))
  const range = max - min || 1
  const innerW = Math.max(80, plotWidth - padL - padR)
  const innerH = H - padT - padB
  const x = (i: number) => padL + (i / (points.length - 1)) * innerW
  const y = (v: number) => padT + innerH - ((v - min) / range) * innerH
  const linePath = points
    .map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`)
    .join(' ')
  const areaPath = `${linePath} L${x(points.length - 1).toFixed(1)},${(padT + innerH).toFixed(1)} L${padL},${(padT + innerH).toFixed(1)} Z`
  const lastVal = points[dotIndex].value
  const prevVal = points[Math.max(0, dotIndex - 1)].value
  const dotY = y(lastVal)
  const labelY = lastVal < prevVal && dotY + 16 <= H - 4 ? dotY + 16 : Math.max(12, dotY - 9)
  return (
    <figure className={local.trend}>
      <figcaption>
        {hover < 0 ? (
          '模拟累计收益曲线'
        ) : (
          <>
            模拟累计收益 · {points[hover].date} · <ReturnValue value={points[hover].value} />
          </>
        )}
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
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.18" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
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
                fontSize="12"
              >
                {formatTick(tick)}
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
          <path d={linePath} fill="none" stroke="currentColor" strokeWidth="2" />
          {hover >= 0 && (
            <line
              x1={x(hover)}
              x2={x(hover)}
              y1={padT}
              y2={padT + innerH}
              stroke="currentColor"
              strokeOpacity="0.35"
              strokeDasharray="3 3"
            />
          )}
          <circle
            className={returnClass(lastVal) ?? local.flat}
            cx={x(dotIndex)}
            cy={y(points[dotIndex].value)}
            r={hover >= 0 ? '4' : '3.5'}
            fill="currentColor"
            stroke="var(--hh-surface)"
            strokeWidth="1.5"
          />
          {hover < 0 && (
            <text
              className={returnClass(lastVal) ?? local.flat}
              x={x(dotIndex) - 6}
              y={labelY}
              textAnchor="end"
              fill="currentColor"
              fontSize="12"
              fontWeight="500"
              paintOrder="stroke fill"
              stroke="var(--hh-surface)"
              strokeWidth="4"
              strokeLinejoin="round"
            >
              {pct(points[dotIndex].value, true)}
            </text>
          )}
        </svg>
      </div>
      <div className={local.chartDates}>
        <span>{points[0].date}</span>
        <span>{points.at(-1)!.date}</span>
      </div>
      <details className={detailsCss.disclosure}>
        <summary>查看每天的累计收益</summary>
        <div className={detailsCss.disclosureBody}>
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
                  <td>
                    <ReturnValue value={p.value} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  )
}
