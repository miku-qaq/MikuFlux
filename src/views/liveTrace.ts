import { gpuIdentity } from '../model.ts'
import type { Host, Sample } from '../types'
import type { StreamMessage } from '../desktop'
import { parseTrace, type Span } from './traceParser.ts'

export interface Connections {
  hosts: (Host & { rows: Sample[] })[]
  preferred: string
  locate: (sample: Sample, index?: number) => void
  selected: boolean
}
export interface Timing {
  host: string
  samples: Sample[]
  locate?: Connections['locate']
}
export type Packet = Record<string, unknown> & {
  ts: number
  dur: number
  name: string
  ph: 'X'
  args?: Record<string, unknown>
}
export type Feed = Omit<StreamMessage, 'events' | 'dropped'> & {
  records: Packet[]
  received?: number
  dropped: number
  resets: number
  evicted: number
  resetReason?: string
}
export const limit = 4096
export function startFeed(host: string, id: number): Feed {
  return {
    host,
    id,
    type: 'traceStream',
    status: 'connecting',
    records: [],
    dropped: 0,
    resets: 0,
    evicted: 0,
  }
}
export const subscribed = (f: Feed) => f.status !== 'stopped' && f.status !== 'error'
function valid(value: unknown): value is Packet {
  if (typeof value !== 'object' || !value) return false
  const e = value as Packet
  return (
    e.ph === 'X' &&
    typeof e.name === 'string' &&
    !!e.name.trim() &&
    Number.isFinite(e.ts) &&
    Number.isFinite(e.dur) &&
    e.ts >= 946684800000000 &&
    e.ts + e.dur > e.ts &&
    e.ts + e.dur < 4102444800000000
  )
}
// The wire is in completion order. Re-sort by start time only after selecting a run.
// Never stitch events across an inode change or a truncation.
export function updateFeed(prev: Feed, msg: StreamMessage, now: number): Feed {
  if (msg.id !== prev.id || msg.host !== prev.host || !subscribed(prev)) return prev
  const reset = msg.status === 'reset'
  const incoming = msg.status === 'live' ? (msg.events ?? []) : []
  const good = incoming.filter(valid)
  const next = reset ? [] : good.length ? [...prev.records, ...good] : prev.records
  const removed = Math.max(0, next.length - limit)
  return {
    ...prev,
    status: msg.status,
    reason: msg.reason,
    resetReason: reset ? msg.reason : prev.resetReason,
    records: removed ? next.slice(removed) : next,
    dropped: prev.dropped + (msg.dropped ?? 0) + incoming.length - good.length,
    resets: prev.resets + Number(reset),
    evicted: prev.evicted + removed,
    received: good.length ? now : reset ? undefined : prev.received,
  }
}
export function runName(e: Packet) {
  const key = e.args?.run ?? e.run
  return typeof key === 'string' || typeof key === 'number' ? String(key) : ''
}
export function viewRun(records: Packet[], pinned?: string) {
  const runs = [...new Set(records.map(runName))].reverse()
  const run = pinned ?? (records.length ? runName(records.at(-1)!) : '')
  const raw = records.filter((e) => runName(e) === run)
  if (!raw.length) return { runs, run, raw }
  const data = parseTrace(raw)
  const recent = data.events.slice().sort((a, b) => b.end - a.end || b.start - a.start)
  const last =
    recent.find((e) => !/^(?:Training[ _-]?Step|ProfilerStep|Step)[\s#:_-]*\d+$/i.test(e.name)) ?? recent[0]
  // Display the last *finished* event, never imply a kernel is still running.
  const cursor = last.start + (last.end - last.start) / 2
  return { runs, run, raw, data, recent, cursor, last }
}
// CUDA visible ordinals, ranks, PCI addresses and MIG handles are not physical GPU identities.
export function deviceAtSample(sample: Sample, devices: string[]) {
  const id = gpuIdentity(devices[0])
  if (!id || devices.some((device) => gpuIdentity(device) !== id)) return
  const matches = sample.gpus.filter((gpu) => gpu.vendor === 'NVIDIA' && gpuIdentity(gpu.uuid) === id)
  if (matches.length === 1) return matches[0].index
}
export function sameHostSampleIndex(samples: Sample[], host: string) {
  const rows = samples.filter(
    (s) => s.host === host && !s.demo && Number.isFinite(s.remoteTs) && s.interval > 0,
  )
  // A backward clock jump or duplicate timestamps make correspondence ambiguous.
  const ambiguous = rows.some((s, i) => i > 0 && s.remoteTs! <= rows[i - 1].remoteTs!)
  return (us: number) => {
    if (!Number.isFinite(us) || ambiguous) return
    const t = us / 1000
    let lo = 0,
      hi = rows.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (rows[mid].remoteTs! <= t) lo = mid + 1
      else hi = mid
    }
    const s = rows[lo - 1]
    if (s && t - s.remoteTs! <= s.interval * 1000) return s
  }
}

export function annotation(e: Span, zh: boolean) {
  return [
    e.run,
    e.step && 'Step ' + e.step,
    e.layer && (zh ? '层 ' : 'Layer ') + e.layer,
    e.module,
    e.parallel,
    e.group,
    e.microbatch && (zh ? '微批 ' : 'Microbatch ') + e.microbatch,
    e.peer && (zh ? '目标 Rank ' : 'Peer ') + e.peer,
    e.expert && (zh ? '专家 ' : 'Expert ') + e.expert,
    e.tokens != null && e.tokens + ' tokens',
    e.loss != null && 'Loss ' + Number(e.loss.toPrecision(6)),
  ]
    .filter(Boolean)
    .join(' · ')
}
