import type { Span } from './traceParser'
import { dispatchTokens } from './flowAnalysis.ts'

export interface Route {
  from: string
  to: string
  expert: string
  count: number
  first: Span
  spans: Span[]
}
export interface Bundle {
  key: string
  step: string
  group: string
  layer?: string
  run: string
  start: number
  total: number
  remote: number
  edges: Map<string, Route>
  sources: Map<string, number>
  destinations: Map<string, number>
}
// Count observed assignments, not unique tokens (top-k may repeat a token).
// Keep the destination rank in the expert key because IDs can be rank-local.
export function routes(events: Span[]) {
  const bundles = new Map<string, Bundle>()
  for (const e of events) {
    const n = dispatchTokens(e)
    if (n == null || !e.run || !e.group || !e.step || !e.peer || !e.rank || !e.expert) continue
    const key = JSON.stringify([e.run, e.group, e.layer, e.step])
    let b = bundles.get(key)
    if (!b) {
      b = {
        key,
        run: e.run,
        group: e.group,
        layer: e.layer,
        step: e.step,
        start: e.start,
        total: 0,
        remote: 0,
        edges: new Map(),
        sources: new Map(),
        destinations: new Map(),
      }
      bundles.set(key, b)
    }
    const end = JSON.stringify([e.peer, e.expert])
    const eid = JSON.stringify([e.rank, e.peer, e.expert])
    const edge = b.edges.get(eid)
    if (edge) {
      edge.count += n
      edge.spans.push(e)
    } else b.edges.set(eid, { from: e.rank, to: e.peer, expert: e.expert, first: e, spans: [e], count: n })
    b.total += n
    if (e.rank !== e.peer) b.remote += n
    b.sources.set(e.rank, (b.sources.get(e.rank) ?? 0) + n)
    b.destinations.set(end, (b.destinations.get(end) ?? 0) + n)
  }
  // The navigation anchor is the first observed annotation of each step.
  const start = new Map<string, number>()
  for (const e of events)
    if (e.step && e.run) {
      const k = JSON.stringify([e.run, e.step])
      if (!start.has(k)) start.set(k, e.start)
    }
  for (const b of bundles.values()) b.start = start.get(JSON.stringify([b.run, b.step])) ?? b.start
  return [...bundles.values()].filter((b) => Number.isSafeInteger(b.total)).sort((a, b) => a.start - b.start)
}
export function currentRoute(rows: Bundle[], t: number) {
  let l = 0,
    h = rows.length
  while (l < h) {
    const i = (l + h) >>> 1
    if (rows[i].start > t) h = i
    else l = i + 1
  }
  return Math.max(0, l - 1)
}
