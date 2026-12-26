import type { Span } from './traceParser.ts'

type Lane = { key: string; events: Span[] }
export interface Scope extends Lane {
  steps: string[]
  layers: string[]
  batches: string[]
}
export interface FlowFilter {
  step?: string
  layer?: string
  microbatch?: string
}

function add(groups: Map<string, Lane>, key: string, event: Span) {
  const lane = groups.get(key)
  if (lane) lane.events.push(event)
  else groups.set(key, { key, events: [event] })
}

function labels(events: Span[], field: keyof FlowFilter) {
  return [...new Set(events.map((e) => e[field]).filter((v): v is string => !!v))]
}

// Each file is already independent. Within one file, never join the clocks of
// two runs, ranks or processes. A missing identity stays distinct from "0".
export function modelScopes(events: Span[]): Scope[] {
  const groups = new Map<string, Lane>()
  for (const e of events) {
    if (!(e.module || e.layer || e.microbatch || e.group || e.parallel || e.expert || e.peer)) continue
    add(groups, JSON.stringify([e.run, e.rank, e.pid]), e)
  }
  return [...groups.values()].map((scope) => ({
    ...scope,
    steps: labels(scope.events, 'step'),
    layers: labels(scope.events, 'layer'),
    batches: labels(scope.events, 'microbatch'),
  }))
}

export function moduleKey(e: Span) {
  return JSON.stringify([e.layer, e.module])
}

type Period = [number, number]
function communicationLane(lane: Lane) {
  const intervals: Period[] = []
  for (const event of lane.events) {
    const last = intervals.at(-1)
    if (!last || last[1] < event.start) intervals.push([event.start, event.end])
    else last[1] = Math.max(last[1], event.end)
  }
  const duration = intervals.reduce((sum, [a, b]) => sum + (b - a), 0)
  return { ...lane, intervals, duration }
}

// Only count a token assignment on the explicitly directed dispatch record.
// In particular, Combine, collective kernels and expert compute may repeat the
// same token metadata. A zero-token dispatch is a real observation.
export function dispatchTokens(e: Span) {
  if (e.op !== 'MoE Dispatch' || !e.rank || !e.peer || !e.expert) return null
  return e.tokens != null && Number.isSafeInteger(e.tokens) && e.tokens >= 0 ? e.tokens : null
}

interface Expert {
  id: string
  events: Span[]
  tokens: number
}

export function analyzeFlow(scope: Scope, filter: FlowFilter = {}) {
  const events = scope.events.filter(
    (e) =>
      (!filter.step || e.step === filter.step) &&
      (!filter.layer || e.layer === filter.layer) &&
      (!filter.microbatch || e.microbatch === filter.microbatch),
  )
  const modules = new Map<string, Lane>()
  const namedLayers = new Set<string>()
  const groups = new Map<string, Lane>()
  const parallel = new Set<string>()
  const routes: Span[] = []
  const assignments = new Map<string, Expert>()
  let total = 0,
    counted = 0
  const seen = new Set<Span>()
  for (const event of events) {
    if (event.module && event.layer) namedLayers.add(event.layer)
    if (event.layer || event.module) add(modules, moduleKey(event), event)
    if (event.parallel) parallel.add(event.parallel)
    if (event.kind === 'communication' && event.group) {
      add(groups, JSON.stringify([event.parallel, event.group, event.device]), event)
    }
    // A peer on a collective or receive call does not identify an outgoing
    // dispatch. Keep those calls in the event list, without directed edges.
    if (event.op !== 'MoE Dispatch' || !event.rank || !event.peer || seen.has(event)) continue
    seen.add(event)
    routes.push(event)
    const tokens = dispatchTokens(event)
    if (tokens == null || !event.expert) continue
    let expert = assignments.get(event.expert)
    if (!expert) {
      expert = { id: event.expert, events: [], tokens: 0 }
      assignments.set(event.expert, expert)
    }
    expert.tokens += tokens
    expert.events.push(event)
    total += tokens
    counted++
  }
  const experts = [...assignments.values()].sort((a, b) => b.tokens - a.tokens)
  const peakRatio = total > 0 && experts.length > 1 ? experts[0].tokens / (total / experts.length) : null
  return {
    events,
    // A layer-only collective does not imply another module in that layer.
    // Preserve the event in the list and on the group timeline.
    modules: [...modules.values()].filter(
      ({ events: [e] }) => e.module || !e.layer || !namedLayers.has(e.layer),
    ),
    parallel: [...parallel],
    groups: [...groups.values()].map(communicationLane),
    routes,
    experts,
    total,
    counted,
    peakRatio,
  }
}

// Events come sorted by start. Ignore expired blocks even if the first
// annotation in the model wraps thousands of operators.
export function indexFlow(events: Span[]) {
  const size = 128
  const ends: number[] = []
  for (let i = 0; i < events.length; i++) {
    const block = Math.floor(i / size)
    ends[block] = Math.max(ends[block] ?? -Infinity, events[i].end)
  }
  return (cursor: number) => {
    const active: Span[] = []
    for (let b = 0; b < ends.length && events[b * size].start <= cursor; b++) {
      if (ends[b] <= cursor) continue
      const end = Math.min(events.length, (b + 1) * size)
      for (let i = b * size; i < end && events[i].start <= cursor; i++) {
        if (events[i].end > cursor) active.push(events[i])
      }
    }
    return active
  }
}

export function nextAnnotation(events: Span[], cursor: number) {
  let lo = 0,
    hi = events.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (events[mid].start <= cursor) lo = mid + 1
    else hi = mid
  }
  return events[lo] ?? events[0]
}
