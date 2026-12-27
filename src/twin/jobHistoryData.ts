import { nearestBefore } from '../model.ts'
import type { Sample } from '../types.ts'
import { jobsAt, recentJob, type Job } from '../views/jobs.ts'

export const windowMs = 60_000
export type Metric = 'sm' | 'vram'
export interface Reading {
  ts: number
  interval: number
  join: boolean
  x: number
  sm?: number
  vram?: number
}

// recentJob filters host, PID incarnation and device, and de-duplicates pmon.
// VRAM is the process allocation in MiB, independent of pmon's activity %.
export function readHistory(history: Sample[], current: Sample, task: Job) {
  const from = current.ts - windowMs
  const active = jobsAt(current).find((j) => j.key === task.key)
  if (!active) return []
  const observed = new Map(recentJob(history, current, active).map((p) => [p.ts, p]))
  const readings: Reading[] = []
  let prior: Reading | undefined
  function take(s: Sample) {
    if (s.demo || s.host !== current.host) return
    const point = observed.get(s.ts)
    if (!point) {
      prior = undefined
      return
    }
    const process = s.processes?.find((p) => p.pid === task.process.pid && p.gpu === task.gpu.index)
    const memory = process?.memory
    const at = process?.observation?.smAt
    const sm =
      at != null && s.remoteTs != null && at <= s.remoteTs && s.remoteTs - at <= 5000 ? point.sm : undefined
    const interval = s.interval * 1000
    const row: Reading = {
      ts: s.ts,
      x: ((s.ts - from) / windowMs) * 100,
      interval,
      join: !!prior && s.ts > prior.ts && s.ts - prior.ts <= 1.5 * Math.min(prior.interval, interval),
      sm: task.gpu.vendor === 'NVIDIA' && sm != null && sm >= 0 && sm <= 100 ? sm : undefined,
      vram: memory != null && Number.isFinite(memory) && memory >= 0 ? memory : undefined,
    }
    readings.push(row)
    prior = row
  }
  for (let i = nearestBefore(history, from - 1) + 1; i < history.length && history[i].ts < current.ts; i++)
    take(history[i])
  take(current)
  return readings
}

// Each contiguous run starts with a new move. Individual dots still mark
// observations when the run contains a single point, including measured zero.
export function makeTrack(rows: Reading[], field: Metric) {
  const values = rows.flatMap((p) => p[field] ?? [])
  const min = values.length ? Math.min(...values) : undefined
  const max = values.length ? Math.max(...values) : undefined
  // Keep small allocations from filling the chart on a one-MiB change.
  const span = field === 'sm' ? 100 : Math.max(64, (max ?? 0) * 0.05, (max ?? 0) - (min ?? 0))
  const baseline = field === 'sm' ? 0 : Math.max(0, ((min ?? 0) + (max ?? 0) - span) / 2)
  const dots: { x: number; y: number; ts: number }[] = []
  let joined = false,
    path = ''
  for (const row of rows) {
    const value = row[field]
    if (value == null) {
      joined = false
      continue
    }
    const y = 21 - (18 * (value - baseline)) / span
    dots.push({ x: row.x, y, ts: row.ts })
    path += (joined && row.join ? 'L' : 'M') + row.x.toFixed(2) + ' ' + y.toFixed(2)
    joined = true
  }
  return { path, dots, min, max }
}

export function closestReading(rows: Reading[], ts: number) {
  let closest: Reading | undefined
  for (const row of rows) {
    const distance = Math.abs(row.ts - ts)
    if (distance <= 0.5 * row.interval && (!closest || distance < Math.abs(closest.ts - ts))) closest = row
  }
  return closest && (closest.sm != null || closest.vram != null) ? closest : undefined
}
