import { nsightReader } from './nsight.ts'
import { readHardware } from './traceHardware.ts'
import type { Sample } from '../types'
import { decodePerfetto } from './perfetto.ts'
// Chrome Trace event timestamps and durations are in microseconds, even if
// displayTimeUnit asks a viewer to format the axis in another unit.
export type EventKind = 'compute' | 'communication' | 'phase' | 'other'
export interface Span {
  name: string
  category: string
  kind: EventKind
  op: string
  start: number
  end: number
  pid: string
  tid: string
  rank: string
  device: string
  stream: string
  kernel: boolean
  track?: string
  trackName?: string
  step?: string
  layer?: string
  module?: string
  expert?: string
  peer?: string
  group?: string
  parallel?: string
  microbatch?: string
  run?: string
  tokens?: number
  loss?: number
}
export interface TraceData {
  samples?: Sample[]
  events: Span[]
  origin: number
  duration: number
  skipped: number
}

type Raw = Record<string, unknown>
function record(value: unknown): Raw {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {}
}
function label(...candidates: unknown[]) {
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}
// Only copy scalar, explicit annotations. No ranks inferred from CPU threads,
// CUDA ordinals, expert names or wall-clock coincidences.
function annotations(args: Raw, run: unknown) {
  const out: Partial<Span> = {}
  for (const field of [
    'step',
    'layer',
    'module',
    'expert',
    'peer',
    'group',
    'parallel',
    'microbatch',
    'run',
  ] as const) {
    const value = label(args[field], field === 'run' ? run : null)
    if (value && value.length <= 256 && [...value].length <= 128 && !/[\x00-\x1f\x7f-\x9f]/.test(value))
      out[field] = value
  }
  if (typeof args.tokens === 'number' && Number.isSafeInteger(args.tokens) && args.tokens >= 0)
    out.tokens = args.tokens
  if (typeof args.loss === 'number' && Number.isFinite(args.loss)) out.loss = args.loss
  return out
}
const names: [RegExp, EventKind, string][] = [
  [/all[ _-]?reduce/i, 'communication', 'All-Reduce'],
  [/all[ _-]?gather/i, 'communication', 'All-Gather'],
  [/reduce[ _-]?scatter/i, 'communication', 'Reduce-Scatter'],
  [/all[ _-]?to[ _-]?all|all2all/i, 'communication', 'All-to-All'],
  [/(?:nccl|^|\b|_)send[ _-]?(recv|receive)/i, 'communication', 'Send/Receive'],
  [/(?:nccl|^|\b|_)(send|recv|receive)\b/i, 'communication', 'Send/Receive'],
  [/(?:moe|expert|token).*dispatch/i, 'phase', 'MoE Dispatch'],
  [/(?:moe|expert|token).*combine/i, 'phase', 'MoE Combine'],
  [/pipeline[ _-]?bubble/i, 'phase', 'Pipeline Bubble'],
  [/optimizer.*step/i, 'phase', 'Optimizer Step'],
  [/gemm|matmul|^aten::(mm|addmm|bmm)$/i, 'compute', 'GEMM'],
  [/attention|flash_attn|flash_fwd|flash_bwd/i, 'compute', 'Attention'],
  [/backward|^bwd\b/i, 'phase', 'Backward'],
  [/forward|^fwd\b/i, 'phase', 'Forward'],
]
function classify(name: string): [EventKind, string] {
  for (const [pattern, kind, op] of names) {
    if (pattern.test(name)) return [kind, op]
  }
  return ['other', 'Other']
}

export function parseTrace(data: unknown): TraceData {
  const root = record(data)
  const raw = Array.isArray(data) ? data : root.traceEvents
  if (!Array.isArray(raw)) throw new Error('format')
  const builder = traceBuilder(root)
  for (const item of raw) builder.consume(record(item))
  return builder.finish()
}

// JSONL readers pass one record at a time. Keep only normalized spans, never
// the decoded source, the JSON object list and normalized spans together.
function traceBuilder(root: Raw) {
  const rootRank = label(record(root.distributedInfo).rank, root.rank)
  const pending = new Map<string, Raw[]>()
  const events: Span[] = []
  let skipped = 0
  let last = -Infinity

  function add(source: Raw, end: number) {
    const start = source.ts
    const name = label(source.name)
    if (
      !name ||
      typeof start !== 'number' ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end <= start
    ) {
      skipped++
      return
    }
    const args = record(source.args)
    const category = label(source.cat)
    const [kind, op] = classify(name)
    events.push({
      name,
      category,
      ...(label(args.track_uuid) ? { track: label(args.track_uuid), trackName: label(args.track_name) } : {}),
      ...annotations(args, source.run ?? root.run),
      kind,
      op,
      start,
      end,
      pid: label(source.pid),
      tid: label(source.tid),
      rank: label(args.rank, args.Rank, source.rank, rootRank),
      device: label(args.device, args['Device Id'], args.deviceId, args['Device ID'], source.device),
      stream: label(args.stream, args['Stream Id'], args.streamId, args['Stream ID'], source.stream),
      kernel: /(?:^|,|\s)(?:(?:gpu|cuda|hip)[ ._-]?)?kernel(?:$|,|\s)/i.test(category),
    })
    last = Math.max(last, end)
  }
  function consume(entry: Raw) {
    const { ph, ts, dur } = entry
    if (ph === 'X') {
      if (typeof ts === 'number' && typeof dur === 'number') add(entry, ts + dur)
      else skipped++
    } else if (ph === 'B' || ph === 'E') {
      const key = JSON.stringify([entry.pid, entry.tid])
      let stack = pending.get(key)
      if (!stack) pending.set(key, (stack = []))
      if (ph === 'B') stack.push(entry)
      else {
        const begin = stack.pop()
        if (begin && typeof ts === 'number') add(begin, ts)
        else skipped++
      }
    } else skipped++
  }
  function finish(): TraceData {
    for (const stack of pending.values()) skipped += stack.length
    if (!events.length) throw new Error('empty')
    events.sort((a, b) => a.start - b.start || b.end - a.end)
    const origin = events[0].start
    for (const span of events) {
      span.start -= origin
      span.end -= origin
    }
    const samples = readHardware(root.mikufluxHardware)
    return { events, origin, duration: last - origin, skipped, ...(samples ? { samples } : {}) }
  }
  return { consume, finish }
}

type Interval = [number, number]
function union(intervals: Interval[], start: number, end: number) {
  const last = intervals[intervals.length - 1]
  if (last && last[1] >= start) last[1] = Math.max(last[1], end)
  else intervals.push([start, end])
}

// Group by process as well as rank and device. This deliberately forgoes
// comparison between different processes with no shared clock guarantee.
export function overlap(events: Span[], begin = 0, end = Infinity) {
  const groups = new Map<string, { compute: Interval[]; communication: Interval[] }>()
  for (const event of events) {
    if (!event.kernel || !event.device || (!event.rank && !event.pid)) continue
    if (event.kind !== 'compute' && event.kind !== 'communication') continue
    const a = Math.max(begin, event.start)
    const b = Math.min(end, event.end)
    if (a >= b) continue
    const key = JSON.stringify([event.run, event.rank, event.pid, event.device])
    let group = groups.get(key)
    if (!group) groups.set(key, (group = { compute: [], communication: [] }))
    union(group[event.kind], a, b)
  }
  let shared = 0,
    communication = 0,
    comparable = 0
  for (const { compute, communication: comm } of groups.values()) {
    if (!compute.length || !comm.length) continue
    comparable++
    for (const [a, b] of comm) communication += b - a
    let i = 0,
      j = 0
    while (i < compute.length && j < comm.length) {
      const [c0, c1] = compute[i],
        [m0, m1] = comm[j]
      shared += Math.max(0, Math.min(c1, m1) - Math.max(c0, m0))
      if (c1 < m1) i++
      else j++
    }
  }
  return { shared, communication, comparable, ratio: communication > 0 ? shared / communication : null }
}

export const fileLimit = 96 * 1024 * 1024
export async function importTrace(file: File) {
  return (await readTrace(file, fileLimit)).data
}
async function readLines(file: File, budget: number) {
  const gzip = /\.gz$/i.test(file.name)
  const stream = gzip ? file.stream().pipeThrough(new DecompressionStream('gzip')) : file.stream()
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const builder = traceBuilder({})
  const csv = /\.csv(?:\.gz)?$/i.test(file.name) ? nsightReader() : undefined
  let bytes = 0,
    skipped = 0
  function line(text: string) {
    if (!text.trim()) return
    if (csv) {
      const event = csv(text)
      if (event) builder.consume(event)
      else if (event !== null) skipped++
      return
    }
    let item: Raw
    try {
      item = record(JSON.parse(text))
    } catch {
      skipped++
      return
    }
    if (item.ph === 'X') builder.consume(item)
    else skipped++
  }
  // Never concatenate a long unterminated line once per chunk.
  let parts: string[] = []
  function split(chunk: string) {
    let start = 0
    for (let i = 0; i < chunk.length; i++) {
      const code = chunk.charCodeAt(i)
      if (code !== 10 && code !== 13) continue
      const tail = chunk.slice(start, i)
      if (parts.length) {
        parts.push(tail)
        line(parts.join(''))
        parts = []
      } else line(tail)
      start = i + 1
    }
    if (start < chunk.length) parts.push(chunk.slice(start))
  }
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > budget) {
        await reader.cancel()
        throw new Error('large')
      }
      split(decoder.decode(value, { stream: true }))
    }
    split(decoder.decode())
    if (parts.length) line(parts.join(''))
    const data = builder.finish()
    data.skipped += skipped
    return { data, bytes }
  } finally {
    reader.releaseLock()
  }
}

export async function readTrace(file: File, budget: number) {
  if (file.size > fileLimit || (!/\.gz$/i.test(file.name) && file.size > budget)) throw new Error('large')
  if (/\.(?:jsonl|csv)(?:\.gz)?$/i.test(file.name)) return readLines(file, budget)
  const binary = /\.(?:pftrace|perfetto-trace)(?:\.gz)?$/i.test(file.name)
  const chunks: Uint8Array[] = []
  let text = ''
  let bytes = file.size
  if (file.name.toLowerCase().endsWith('.gz')) {
    const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader()
    const decoder = new TextDecoder()
    let length = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > budget) {
        await reader.cancel()
        throw new Error('large')
      }
      if (binary) chunks.push(value)
      else text += decoder.decode(value, { stream: true })
    }
    bytes = length
    text += decoder.decode()
  } else {
    if (file.size > budget) throw new Error('large')
    if (binary) chunks.push(new Uint8Array(await file.arrayBuffer()))
    else text = await file.text()
  }
  if (binary) {
    let raw = chunks[0] ?? new Uint8Array()
    if (chunks.length > 1) {
      raw = new Uint8Array(bytes)
      let offset = 0
      for (const chunk of chunks) {
        raw.set(chunk, offset)
        offset += chunk.byteLength
      }
    }
    const result = decodePerfetto(raw)
    const data = parseTrace(result)
    data.skipped += result.skipped
    return { data, bytes }
  }
  return { data: parseTrace(JSON.parse(text)), bytes }
}
