import type { Span } from './traceParser.ts'

export type CallKind = 'forward' | 'backward' | 'collective' | 'send' | 'receive' | 'exchange'
export interface Call {
  event: Span
  kind: CallKind
  // Visible interval. Keep event intact for inspection in the event table.
  start: number
  end: number
}
export interface Schedule {
  key: string
  parallel: 'PP' | 'TP'
  run?: string
  step?: string
  calls: Call[]
  batches: string[]
  anchor: number
  start: number
  end: number
}
export interface Lane {
  key: string
  rank: string
  pid: string
  batch?: string
  tracks: Call[][]
}
const order = new Intl.Collator('en', { numeric: true }).compare

// The recorder may use "Send/Receive · receive gradient". The generic prefix
// does not specify direction. Only the remaining explicit verb can do that.
function classify(e: Span): CallKind | undefined {
  const name = e.name.replace(/^send[ /_-]?(?:recv|receive)\b/i, '').trim()
  const sender = /(?:^|[\s:._·/-])i?send(?:$|[\s:._·/-])/i.test(name)
  const receiver = /(?:^|[\s:._·/-])i?(?:recv|receive)(?:$|[\s:._·/-])/i.test(name)
  if (sender !== receiver) return sender ? 'send' : 'receive'
  if (e.op === 'Send/Receive' || (sender && receiver)) return 'exchange'
  if (e.kind === 'communication' || /^(?:broadcast|barrier|reduce|gather|scatter)\b/i.test(name))
    return 'collective'
  if (e.op === 'Forward') return 'forward'
  if (e.op === 'Backward') return 'backward'
}

// The caller passes one recording or one subscribed host only. Preserve raw
// times. Never estimate clock offsets by aligning starts or matching peers.
export function schedules(events: Span[], range?: readonly [number, number]) {
  const groups = new Map<string, Schedule>()
  const markers = new Map<string, number>()
  for (const event of events) {
    const parallel = event.parallel?.toUpperCase()
    if (parallel !== 'PP' && parallel !== 'TP') continue
    const start = range ? Math.max(range[0], event.start) : event.start
    const end = range ? Math.min(range[1], event.end) : event.end
    if (end <= start || event.kernel) continue
    const kind = classify(event)
    const marker = /^(?:Training[ _-]?Step|ProfilerStep|Step)[\s#:_-]*(\d+)$/i.exec(event.name)?.[1]
    if (!kind && (!marker || (event.step && event.step !== marker))) continue
    const { run, rank, pid } = event
    const step = event.step ?? marker
    const key = JSON.stringify([parallel, run, step, run && rank ? null : [rank, pid]])
    if (!kind) {
      markers.set(key, Math.min(markers.get(key) ?? Infinity, event.start))
      continue
    }
    let group = groups.get(key)
    if (!group) {
      group = { key, parallel, run, step, calls: [], batches: [], anchor: event.start, start, end }
      groups.set(key, group)
    }
    group.start = Math.min(group.start, start)
    group.end = Math.max(group.end, end)
    group.calls.push({ kind, event, start, end })
  }
  for (const group of groups.values()) {
    group.calls.sort((a, b) => a.event.start - b.event.start || b.event.end - a.event.end)
    // Follow the step marker even before the first host call. Its timestamp
    // selects the group only, never stretches a call or shifts the axis.
    group.anchor = Math.min(markers.get(group.key) ?? Infinity, group.calls[0].event.start)
    group.batches = [
      ...new Set(group.calls.map((c) => c.event.microbatch).filter((b): b is string => !!b)),
    ].sort(order)
  }
  return [...groups.values()].sort((a, b) => a.anchor - b.anchor)
}

// Partition intersecting intervals instead of covering Send/Receive with the
// surrounding Forward/Backward. An unused interval has no assigned meaning.
export function scheduleLanes(calls: Call[], byBatch: boolean) {
  const rows = new Map<string, Lane>()
  for (const call of calls) {
    const { rank, pid, microbatch, start } = call.event
    const batch = byBatch ? microbatch : undefined
    const key = JSON.stringify([rank, pid, batch])
    let lane = rows.get(key)
    if (!lane) {
      lane = { key, rank, pid, batch, tracks: [] }
      rows.set(key, lane)
    }
    const track = lane.tracks.find((t) => t.at(-1)!.event.end <= start)
    if (track) track.push(call)
    else lane.tracks.push([call])
  }
  return [...rows.values()].sort(
    (a, b) => order(a.batch ?? '', b.batch ?? '') || order(a.rank, b.rank) || order(a.pid, b.pid),
  )
}

export function scheduleAt(groups: Schedule[], cursor: number) {
  let lo = 0,
    hi = groups.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (groups[mid].anchor <= cursor) lo = mid + 1
    else hi = mid
  }
  return groups[Math.max(0, lo - 1)]
}
export function peerDirection(call: Call) {
  const { rank, peer } = call.event
  if (!rank || !peer) return ''
  if (call.kind === 'send') return 'Rank ' + rank + ' → ' + peer
  if (call.kind === 'receive') return 'Rank ' + peer + ' → ' + rank
  return ''
}
