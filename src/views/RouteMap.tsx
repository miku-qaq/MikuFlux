import { useMemo, useState } from 'react'
import { Route as RouteIcon } from 'lucide-react'
import { routes, currentRoute, type Bundle } from './routing'
import type { Span } from './traceParser'
import type { Lang } from '../types'
import './routes.css'

const rowHeight = 30
function Edges({
  row,
  seek,
  z,
  cursor,
}: {
  row: Bundle
  cursor: number
  seek: (n: number) => void
  z: boolean
}) {
  const [hover, highlight] = useState<string>()
  const order = new Intl.Collator('en', { numeric: true }).compare
  const sources = [...row.sources.keys()].sort(order)
  const targets = [...row.destinations.keys()].sort(order)
  const h = Math.max(3, targets.length, sources.length) * rowHeight
  const sy = (i: number) => (h * (i + 0.5)) / sources.length,
    ty = (i: number) => (h * (i + 0.5)) / targets.length
  const width = (n: number) => Math.max(1, (n / Math.max(row.total, 1)) * Math.min(h * 0.42, 96))
  const paths = [...row.edges.entries()].sort((a, b) => a[1].count - b[1].count)
  const current = paths.filter(([, e]) => e.spans.some((s) => s.start <= cursor && cursor < s.end))
  const active = hover ? paths.find(([k]) => k === hover)?.[1] : current[0]?.[1]
  if (paths.length > 128 || sources.length > 12 || targets.length > 12)
    return (
      <p>
        {z
          ? '路由较多，请按 Rank 筛选或展开下方明细。'
          : 'Filter by rank or expand details to inspect a large route set.'}
      </p>
    )
  return (
    <div className="flux-routing">
      <div className="fr-sources">
        {sources.map((r) => (
          <div key={r} data-active={active?.from === r}>
            <span title={r}>Rank {r}</span>
            <b>{row.sources.get(r)}</b>
          </div>
        ))}
      </div>
      <div className="fr-arcs" style={{ height: h }}>
        <svg
          viewBox={'0 0 500 ' + h}
          preserveAspectRatio="none"
          aria-label={z ? '逻辑分发记录' : 'Reported dispatch routes'}
        >
          {paths.map(([k, e]) => {
            const a = sy(sources.indexOf(e.from)),
              b = ty(targets.indexOf(JSON.stringify([e.to, e.expert])))
            const label =
              'Rank ' + e.from + ' → Rank ' + e.to + ' · E' + e.expert + ' · ' + e.count + ' tokens'
            return (
              <g
                key={k}
                tabIndex={0}
                role="button"
                aria-label={label}
                onMouseEnter={() => highlight(k)}
                onMouseLeave={() => highlight(undefined)}
                onFocus={() => highlight(k)}
                onBlur={() => highlight(undefined)}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault()
                    seek(e.first.start)
                  }
                }}
                onClick={() => seek(e.first.start)}
                data-remote={e.from !== e.to}
                data-zero={e.count === 0}
                data-on={current.some(([id]) => k === id)}
                opacity={
                  hover
                    ? hover === k
                      ? 1
                      : 0.16
                    : current.length
                      ? current.some(([id]) => k === id)
                        ? 1
                        : 0.21
                      : 0.76
                }
              >
                <title>{label}</title>
                <path d={'M0 ' + a + ' C195 ' + a + ' 305 ' + b + ' 500 ' + b} strokeWidth={width(e.count)} />
              </g>
            )
          })}
        </svg>
      </div>
      <div className="fr-targets">
        {targets.map((id) => {
          const [peer, expert] = JSON.parse(id)
          return (
            <div key={id} data-active={active?.to === peer && active?.expert === expert}>
              <span title={'Rank ' + peer + ' · E' + expert}>
                R{peer} · E{expert}
              </span>
              <b>{row.destinations.get(id)}</b>
            </div>
          )
        })}
      </div>
      <div className="fr-key">
        <div>
          <strong>{row.total.toLocaleString()}</strong> {z ? '次分发' : 'assignments'}
        </div>
        <span>
          {active
            ? 'R' +
              active.from +
              ' → R' +
              active.to +
              ' · E' +
              active.expert +
              ' · ' +
              active.count +
              ' tokens'
            : z
              ? '已报告 ' + sources.length + ' 个来源'
              : 'From ' + sources.length + ' ranks'}
        </span>
        <span>
          <i />
          {z ? '本 Rank' : 'Local'} <b>{row.total - row.remote}</b>
        </span>
        <span>
          <i />
          {z ? '跨 Rank' : 'Cross-rank'} <b>{row.remote}</b>
        </span>
      </div>
    </div>
  )
}

export default function RouteMap({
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
  const rows = useMemo(() => routes(events), [events])
  const [pin, choose] = useState<string>()
  const [expanded, setExpanded] = useState(true)
  if (!rows.length) return null
  const z = lang === 'zh'
  const i = currentRoute(rows, cursor)
  const row = rows.find((b) => b.key === pin) ?? rows[i]
  return (
    <section className="fr-map">
      <header>
        <button aria-expanded={expanded} onClick={() => setExpanded((x) => !x)}>
          <RouteIcon size={14} />
          {z ? 'Token 路由' : 'Token routes'} {expanded ? '−' : '+'}
        </button>
        <select
          aria-label={z ? '路由分组' : 'Route group'}
          value={pin === row.key ? row.key : ''}
          onChange={(e) => {
            choose(e.target.value || undefined)
            const next = rows.find((b) => b.key === e.target.value)
            if (next) seek(next.start)
          }}
        >
          <option value="">
            {z ? '跟随' : 'Follow'} · Step {rows[i].step}
          </option>
          {rows.map((r) => (
            <option value={r.key} key={r.key}>
              {r.run} · {r.group} · {r.layer ? 'L' + r.layer + ' · ' : ''}Step {r.step}
            </option>
          ))}
        </select>
        <span>
          {row.group} {row.layer && ' · L' + row.layer}
        </span>
        <small>
          {z
            ? '按步汇总可见记录 · 线宽表示 Token 数 · 点击跳至分发'
            : 'Visible assignments per step · Width encodes token count · Click to seek'}
        </small>
      </header>
      {expanded && <Edges key={row.key} cursor={cursor} row={row} seek={seek} z={z} />}
    </section>
  )
}
