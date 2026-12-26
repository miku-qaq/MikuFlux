import type { Span, EventKind } from '../views/traceParser'
import { trainingSteps } from '../views/traceSteps.ts'
import type { Lang } from '../types'
import { deviceLabel } from '../model.ts'

export const channels: EventKind[] = ['compute', 'communication', 'phase', 'other']
export interface TraceGroup {
  events: Span[]
  title: string
  sub: string
  step?: string
  start: number
  end: number
}
export interface TraceFrame {
  group: TraceGroup
  current: Span | undefined
  lanes: (Span | undefined)[]
  progress: number
  eventProgress: number
  phase: string
  detail: string
}
const empty = (s: string) => s || '?'
const isCPU = (s: Span) => /(?:^|,)(?:cpu(?:_op)?|python_function)(?:,|$)/i.test(s.category)
const ident = (s: Span) =>
  JSON.stringify([
    s.track,
    s.run,
    s.rank,
    s.pid,
    s.device,
    s.device ? '' : s.kernel ? 'kernel' : 'host',
    s.device ? '' : s.tid,
  ])
const isWrapper = (s: Span) => s.category === 'Trace' && /^PyTorch Profiler(?: |$)/.test(s.name)
const compare = new Intl.Collator('en', { numeric: true }).compare
const bySource = (a: TraceGroup, b: TraceGroup) => {
  const [x] = a.events
  const [y] = b.events
  return (
    compare(x.rank, y.rank) || compare(x.device, y.device) || compare(x.pid, y.pid) || compare(x.tid, y.tid)
  )
}

// Preserve compact tensor labels such as GEMM · QKᵀ from instrumented code.
// Vendor kernel signatures are usually very long; the full name is in the inspector.
const computeLabel = (e?: Span) =>
  e && isCPU(e) && /^(?:GEMM(?: gradient)? · |Causal Attention)/i.test(e.name) ? e.name : e?.op
const labelledPhase = (s: Span) =>
  s.kind === 'phase' &&
  /^(?:Forward|Backward|Optimizer[ ._-]Step(?:#.+)?|MoE[ ._-](?:Dispatch|Combine)|Pipeline[ ._-]Bubble)$/i.test(
    s.name,
  )

// Index once per filtered event list. A thread and a device never merge,
// even when both carry the same rank or a stream number happens to match.
export function traceGroups(events: Span[], lang: Lang) {
  const z = lang === 'zh'
  const byKey = new Map<string, Span[]>()
  const kinds = new Set<EventKind>()
  for (const e of events) {
    if (isWrapper(e)) continue
    kinds.add(e.kind)
    const id = ident(e)
    const group = byKey.get(id)
    if (group) group.push(e)
    else byKey.set(id, [e])
  }
  const groups: TraceGroup[] = []
  let heading = ''
  for (const spans of byKey.values()) {
    const first = spans[0]
    const rank = first.rank ? 'Rank ' + first.rank : ''
    const process = first.pid ? 'PID ' + first.pid : ''
    const thread = (z ? '线程 ' : 'Thread ') + empty(first.tid)
    const cpu = !first.device && !first.kernel && spans.some(isCPU)
    const label = first.device
      ? (z ? '设备 ' : 'Device ') + deviceLabel(first.device)
      : first.kernel
        ? 'Kernel'
        : (cpu ? 'CPU ' : '') + thread
    const title = [first.run, rank, first.trackName || label].filter(Boolean).join(' · ')
    const sub = [
      process,
      !first.device && (z ? '未标设备' : 'No device ID'),
      !first.device && first.kernel && thread,
    ]
      .filter(Boolean)
      .join(' · ')
    if (byKey.size === 1 && cpu) {
      const steps = trainingSteps(spans)
      if (steps.length >= 2 && steps.length <= 8) {
        const rows: TraceGroup[] = steps.map(({ number, marker }) => ({
          events: [],
          step: number,
          title: 'Step ' + number,
          sub: title,
          start: marker.start,
          end: marker.end,
        }))
        let i = 0
        for (const e of spans) {
          while (i < rows.length && rows[i].end <= e.start) i++
          // Never drop out-of-step events or invent a boundary to fit them.
          if (i === rows.length || e.start < rows[i].start || e.end > rows[i].end) {
            i = -1
            break
          }
          rows[i].events.push(e)
        }
        if (i >= 0) {
          groups.push(...rows)
          heading = title + ' · ' + (z ? '每块芯片表示一个训练步' : 'One chip per training step')
          continue
        }
      }
    }
    let end = first.end
    for (const e of spans) end = Math.max(end, e.end)
    groups.push({ events: spans, title, sub, start: first.start, end })
  }
  if (!heading) {
    groups.sort(bySource)
    const devices = groups.filter((g) => g.events[0].device).length
    heading =
      devices === groups.length
        ? z
          ? '按设备和进程分组'
          : 'By device and process'
        : devices
          ? z
            ? '设备与线程 · 部分未标设备'
            : 'Devices and threads · Some device IDs missing'
          : z
            ? '按记录线程分组 · 未标设备'
            : 'Recorded threads · No device ID'
  }
  return { groups, heading, kinds: channels.filter((k) => kinds.has(k)) }
}

// Build this block index only for the visible page. Long enclosing ranges
// can cover thousands of children, so a naive backwards scan is expensive.
export function indexGroup(group: TraceGroup) {
  const block = 128
  const until: number[] = []
  group.events.forEach((e, i) => {
    const k = Math.floor(i / block)
    until[k] = Math.max(until[k] ?? -Infinity, e.end)
  })
  return (cursor: number): TraceFrame => {
    const lanes: (Span | undefined)[] = [undefined, undefined, undefined, undefined]
    let phase: Span | undefined
    let child: Span | undefined
    const progress = Math.min(1, Math.max(0, (cursor - group.start) / (group.end - group.start)))
    if (cursor >= group.start && cursor < group.end) {
      for (let b = 0; b < until.length && group.events[b * block].start <= cursor; b++) {
        if (until[b] <= cursor) continue
        const limit = Math.min(group.events.length, (b + 1) * block)
        for (let i = b * block; i < limit; i++) {
          const event = group.events[i]
          if (event.start > cursor) break
          if (event.end <= cursor) continue
          lanes[channels.indexOf(event.kind)] = event
          if (!phase && labelledPhase(event)) phase = event
          if (event.category !== 'user_annotation' || event.module || event.expert) child = event
        }
      }
    }
    const [compute, comm, kindPhase, other] = lanes
    const current = compute ?? comm ?? child ?? phase ?? kindPhase ?? other
    const detail =
      [computeLabel(compute), comm?.op].filter(Boolean).join(' + ') ||
      (child && child !== phase
        ? child.expert
          ? child.name + ' · E' + child.expert
          : child.name
        : phase
          ? ''
          : (current?.name ?? ''))
    const eventProgress = current ? (cursor - current.start) / (current.end - current.start) : 0
    return { group, current, lanes, progress, eventProgress, phase: phase?.op ?? '', detail }
  }
}
