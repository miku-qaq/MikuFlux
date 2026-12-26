import { useMemo } from 'react'
import type { Span } from './traceParser'
import type { Lang } from '../types'

// No averaging across ranks, microbatches or experiments. Keep only the most
// recent 48 annotated values per source in this compact navigation strip.
export default function LossTrend({
  events,
  cursor,
  lang,
  seek,
}: {
  events: Span[]
  cursor: number
  lang: Lang
  seek: (n: number) => void
}) {
  const z = lang === 'zh'
  const series = useMemo(() => {
    const groups = new Map<string, Span[]>()
    for (const e of events) {
      if (e.loss == null || !e.rank) continue
      const key = JSON.stringify([e.run, e.rank, e.pid])
      let rows = groups.get(key)
      if (!rows) {
        rows = []
        groups.set(key, rows)
      }
      rows.push(e)
    }
    return [...groups.entries()]
      .sort(([, a], [, b]) => a[0].rank.localeCompare(b[0].rank, 'en', { numeric: true }))
      .slice(0, 2)
      .map(([key, group]) => {
        const rows = group.slice(-48)
        const losses = rows.map((r) => r.loss!)
        const lo = Math.min(...losses),
          hi = Math.max(...losses)
        const points = rows.map((r, i) => ({
          x: 5 + (i * 66) / Math.max(1, rows.length - 1),
          y: hi === lo ? 12 : 20 - (16 * (r.loss! - lo)) / (hi - lo),
        }))
        return { key, rows, points }
      })
  }, [events])
  if (!series.length) return null
  return (
    <div className="loss-trend">
      {series.map(({ key, rows, points }) => {
        const i = Math.max(
          0,
          rows.findLastIndex((e) => cursor >= e.start),
        )
        const r = rows[i]
        const description = (e: Span) =>
          [e.run, 'Rank ' + e.rank, e.step && 'Step ' + e.step, 'Loss ' + e.loss!.toPrecision(6)]
            .filter(Boolean)
            .join(' · ')
        return (
          <div key={key} title={description(r)}>
            <span>R{r.rank} · Loss</span>
            <b>{r.loss!.toFixed(4)}</b>
            <svg width="76" height="24" viewBox="0 0 76 24">
              <polyline
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                points={points.map((p) => p.x + ',' + p.y).join(' ')}
              />
              {points.map((p, j) => (
                <g
                  role="button"
                  aria-label={(z ? '定位' : 'Seek') + ' ' + description(rows[j])}
                  tabIndex={0}
                  key={j}
                  onClick={() => seek(rows[j].start)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      seek(rows[j].start)
                    }
                  }}
                >
                  <title>{description(rows[j])}</title>
                  <circle cx={p.x} cy={p.y} r={i === j ? 3.5 : 2.25} fill="currentColor" />
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={Math.min(7, 33 / Math.max(1, points.length - 1))}
                    fill="transparent"
                  />
                </g>
              ))}
            </svg>
          </div>
        )
      })}
    </div>
  )
}
