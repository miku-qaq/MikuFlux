import type { GPU, Num, Sample } from '../types.ts'
import { nearestBefore } from '../model.ts'
import { matchingDevice } from './metrics.ts'

export const pulseKeys = ['util', 'memUtil', 'rx', 'tx'] as const
export type PulseKey = (typeof pulseKeys)[number]
export const pulseWindow = 60_000
export interface PulsePoint {
  ts: number
  interval: number
  values: Record<PulseKey, Num>
}

function valid(value: Num, max = Infinity) {
  return value != null && Number.isFinite(value) && value >= 0 && value <= max ? value : null
}

// Each mark is one observation. There is no fill between timestamps, even at
// long sampling intervals. Seeking keeps the selected slot, so require both
// the same card and the same slot when a UUID is available.
export function loadPulse(history: Sample[], sample: Sample, gpu: GPU) {
  const end = sample.ts
  const start = end - pulseWindow
  const points: PulsePoint[] = []
  const peaks: Record<PulseKey, { ts: number; value: number } | null> = {
    util: null,
    memUtil: null,
    rx: null,
    tx: null,
  }
  function add(row: Sample, g: GPU) {
    const values = {
      util: valid(g.util, 100),
      memUtil: valid(g.memUtil, 100),
      rx: valid(g.rx),
      tx: valid(g.tx),
    }
    points.push({ ts: row.ts, interval: row.interval, values })
    for (const key of pulseKeys) {
      const value = values[key]
      const peak = peaks[key]
      // On a plateau, the latest observed maximum is closest to the cursor.
      if (value != null && (!peak || value >= peak.value)) peaks[key] = { ts: row.ts, value }
    }
  }
  for (let i = Math.max(0, nearestBefore(history, start)); i < history.length; i++) {
    const row = history[i]
    if (row.ts >= end) break
    if (row.ts < start || row.host !== sample.host || !!row.demo !== !!sample.demo) continue
    const g = matchingDevice(gpu, row)
    if (g && g.index === gpu.index && g.vendor === gpu.vendor && (gpu.uuid || g.bus === gpu.bus)) add(row, g)
  }
  // Use the inspector's snapshot even if archival data has a conflicting row.
  add(sample, gpu)
  const busMax = Math.max(peaks.rx?.value ?? 0, peaks.tx?.value ?? 0)
  return { points, peaks, start, end, busMax }
}

// Only snap to an actual sample. A pointer in a dropout or over an absent
// counter must not seek to a neighbouring value.
export function pulseHit(points: PulsePoint[], ts: number) {
  let nearest: PulsePoint | undefined
  let distance = Infinity
  for (const point of points) {
    const d = Math.abs(point.ts - ts)
    if (d <= distance) {
      distance = d
      nearest = point
    }
  }
  if (nearest && distance <= Math.min(nearest.interval * 500, 1500)) return nearest
}
