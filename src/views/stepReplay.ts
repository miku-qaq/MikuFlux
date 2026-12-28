import type { Observation, Sample } from '../types.ts'
import { nearestBefore } from '../model.ts'
import { jobKey, type Job } from './jobs.ts'
import { logEntries } from './jobLog.ts'

export interface ReplayStep {
  step: number
  ts: number // Local receipt time of the selected sample. Not the time of the step.
  events: number
  forward: number // Distinct explicit layer indices in this sample
  backward: number
  optimizer: boolean
  loss?: number
}

const limit = 64
const validLoss = (n?: number): n is number => n != null && Number.isFinite(n) && n >= 0 && n <= 1e12

// The scalar at the end of the batch is checked independently by the collector.
// A single available loss is useful here even when there is no curve to draw.
function losses(o: Observation) {
  const { step, loss, series } = o
  const result = new Map<number, number>()
  if (step != null && validLoss(loss)) result.set(step, loss)
  if (
    Array.isArray(series) &&
    series.length >= 2 &&
    series.length <= 32 &&
    series.at(-1)?.step === step &&
    series.at(-1)?.loss === loss &&
    series.every(
      (p, i) =>
        Number.isSafeInteger(p?.step) &&
        p.step > (i ? series[i - 1].step : -1) &&
        (p.loss === undefined || validLoss(p.loss)),
    )
  ) {
    for (const p of series) if (validLoss(p.loss)) result.set(p.step, p.loss)
  }
  return result
}

function observation(s: Sample, job: Job) {
  if (s.demo || !Array.isArray(s.processes)) return
  const devices = s.gpus.filter((g) => g.index === job.gpu.index)
  if (devices.length !== 1) return
  const gpu = devices[0]
  const matches = s.processes.filter((p) => p.pid === job.process.pid && p.gpu === gpu.index)
  if (matches.length !== 1 || jobKey(s, matches[0], gpu) !== job.key) return
  const o = matches[0].observation
  if (
    o?.scope === 'owner' &&
    o.rank === job.observation.rank &&
    o.world === job.observation.world &&
    o.runId === job.observation.runId
  )
    return o
}

export function verifiedProgress(
  o: Observation,
  remote?: number,
): o is Observation & { step: number; logAt: number } {
  const { step, logAt, rank, world } = o
  if (
    o.scope !== 'owner' ||
    o.output !== 'file' ||
    step == null ||
    !Number.isSafeInteger(step) ||
    step < 0 ||
    logAt == null ||
    !Number.isSafeInteger(logAt) ||
    logAt < 1 ||
    (remote != null && logAt > remote) ||
    o.stepScope === 'mismatch'
  )
    return false
  if (rank == null && world == null && o.runId == null) return true
  return (
    o.stepScope === 'matched' &&
    world != null &&
    Number.isSafeInteger(world) &&
    world >= 2 &&
    world <= 65536 &&
    rank != null &&
    Number.isSafeInteger(rank) &&
    rank >= 0 &&
    rank < world
  )
}

function batch(o: Observation, ts: number) {
  const rows = new Map<number, ReplayStep>()
  function row(step: number) {
    let item = rows.get(step)
    if (!item) {
      item = { step, ts, events: 0, forward: 0, backward: 0, optimizer: false }
      rows.set(step, item)
    }
    return item
  }
  for (const [n, loss] of losses(o)) row(n).loss = loss
  if (!Array.isArray(o.events) || o.events.length > 32 || o.events.some((e) => e == null))
    return rows.values()
  // logEntries validates non-decreasing step order. Reset layer sets even
  // when consecutive steps contain identical layer numbers.
  const forward = new Set<number>(),
    backward = new Set<number>()
  let last: number | undefined
  for (const { step, activeLayer, phase } of logEntries(o) ?? []) {
    if (step !== last) {
      forward.clear()
      backward.clear()
      last = step
    }
    const item = row(step)
    item.events++
    if (phase === 'optimizer') item.optimizer = true
    if (activeLayer == null) continue
    if (phase === 'forward') item.forward = forward.add(activeLayer).size
    if (phase === 'backward') item.backward = backward.add(activeLayer).size
  }
  return rows.values()
}

function richer(a: ReplayStep, b: ReplayStep) {
  return (
    a.events - b.events ||
    a.forward + a.backward - b.forward - b.backward ||
    Number(a.optimizer) - Number(b.optimizer) ||
    Number(a.loss != null) - Number(b.loss != null)
  )
}

// Polls often retain a long, unchanged file tail. Avoid rebuilding all its
// sets and rows. Millisecond mtime equality alone cannot prove equal contents.
function sameTail(a: Observation, b: Observation) {
  if (a === b) return true
  if (
    a.loss !== b.loss ||
    a.phase !== b.phase ||
    a.activeLayer !== b.activeLayer ||
    a.layers !== b.layers ||
    a.route ||
    b.route
  )
    return false
  const { series, events } = a
  if (
    series !== b.series &&
    (!Array.isArray(series) ||
      series.length !== b.series?.length ||
      !series.every((p, i) => p && p.step === b.series?.[i]?.step && p.loss === b.series?.[i]?.loss))
  )
    return false
  return (
    events === b.events ||
    (Array.isArray(events) &&
      events.length === b.events?.length &&
      events.every((e, i) => {
        const f = b.events?.[i]
        return (
          e &&
          f &&
          !e.route &&
          !f.route &&
          e.step === f.step &&
          e.phase === f.phase &&
          e.activeLayer === f.activeLayer
        )
      }))
  )
}

// Work backwards through the ordered hardware timeline. A step can occur in many
// overlapping log tails. Choose ONE poll, including its own loss, never a union.
export function replaySteps(history: Sample[], sample: Sample, job: Job): ReplayStep[] {
  const active = observation(sample, job)
  if (!active) return []
  const best = new Map<number, ReplayStep>()
  const end = nearestBefore(history, sample.ts - 1) + 1
  let next: (Observation & { step: number; logAt: number }) | undefined
  let floor = -1
  for (let i = end; i >= 0; i--) {
    const s = i === end ? sample : history[i]
    if (s.host !== sample.host) continue
    const o = i === end ? active : observation(s, job)
    if (!o || !verifiedProgress(o, s.remoteTs)) continue
    const { step, logAt } = o
    // Stop at a restart, a reversed log clock, or a batch too old to improve the index.
    if (step < floor || (next && (step > next.step || logAt > next.logAt))) break
    if (next && step === next.step && logAt === next.logAt && sameTail(o, next)) continue
    next = o
    for (const row of batch(o, s.ts)) {
      if (row.step < floor) continue
      const old = best.get(row.step)
      if (!old || richer(row, old) > 0) best.set(row.step, row)
    }
    if (best.size >= limit && (floor < 0 || best.size > limit)) {
      const keys = [...best.keys()].sort((a, b) => b - a)
      floor = keys[limit - 1]
      for (const key of keys.slice(limit)) best.delete(key)
    }
  }
  return [...best.values()].sort((a, b) => a.step - b.step)
}
