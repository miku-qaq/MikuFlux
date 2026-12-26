import type { GPU, Metric, Num, Proc, Sample } from '../types'

export function display(value: Num | undefined, decimals = 0) {
  return value == null || !Number.isFinite(value) ? '—' : String(Number(value.toFixed(decimals)))
}
export function deviceName(gpu: GPU) {
  return (gpu.vendor === 'Ascend' ? 'NPU ' : 'GPU ') + gpu.index
}
export function matchingDevice(gpu: GPU, frame: Sample) {
  return frame.gpus.find((g) =>
    gpu.uuid
      ? g.uuid === gpu.uuid
      : g.index === gpu.index &&
        g.vendor === gpu.vendor &&
        g.name === gpu.name &&
        !g.uuid &&
        (!g.bus || !gpu.bus || gpu.bus === g.bus),
  )
}
export function calendarDay(timestamp: number) {
  const date = new Date(timestamp)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-')
}
export function clock(timestamp: number) {
  const date = new Date(timestamp)
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}
export function timeLabel(timestamp: number, anchor: number, precise = false) {
  const day = calendarDay(timestamp)
  const prefix = day === calendarDay(anchor) ? '' : day.slice(5) + ' '
  const millis = String(new Date(timestamp).getMilliseconds()).padStart(3, '0')
  return prefix + clock(timestamp) + (precise ? '.' + millis : '')
}
export function elapsed(seconds: Num) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—'
  return [seconds / 3600, (seconds / 60) % 60, seconds % 60]
    .map((n) => String(Math.floor(n)).padStart(2, '0'))
    .join(':')
}
export interface ProcessFilter {
  search: string
  user: string | null // Empty string is unrestricted. Null is an unreported owner.
  self: boolean
  gpu: string
  descending: boolean
}
export function filterProcesses(sample: Sample, filter: ProcessFilter): Proc[] {
  const q = filter.search.toLowerCase().trim()
  return (sample.processes ?? [])
    .filter((p) => {
      if (filter.self && (!sample.user || sample.user !== p.user)) return false
      if (!filter.self && filter.user !== '' && filter.user !== (p.user || null)) return false
      if (filter.gpu && String(p.gpu) !== filter.gpu) return false
      return !q || [p.pid, p.user, p.name, p.command].join(' ').toLowerCase().includes(q)
    })
    .sort((a, b) => {
      if (a.memory == null || b.memory == null) return Number(a.memory == null) - Number(b.memory == null)
      return filter.descending ? b.memory - a.memory : a.memory - b.memory
    })
}
export function processSummary(rows: Proc[]) {
  let known = 0
  let total = 0
  for (const row of rows) {
    if (row.memory == null || !Number.isFinite(row.memory)) continue
    known++
    total += row.memory
  }
  return {
    pids: new Set(rows.map((row) => row.pid)).size,
    devices: new Set(rows.map((row) => row.gpu)).size,
    memory: known ? total : null,
    missing: rows.length - known,
  }
}

export type Point = [number, Num]
// Min/max decimation in timestamp order. Keep the run boundaries, including
// explicit nulls, so downsampling never connects opposite sides of a gap.
export function reduceSeries(points: Point[], start: number, end: number, width: number): Point[] {
  if (points.length <= width * 4) return points
  const result: Point[] = []
  const bucketSize = Math.max(1, (end - start) / width)
  let i = 0
  while (i < points.length) {
    if (points[i][1] == null) {
      result.push(points[i++])
      while (i < points.length && points[i][1] == null) i++
      continue
    }
    const left = i
    const right = start + (Math.floor((points[i][0] - start) / bucketSize) + 1) * bucketSize
    let low = i,
      high = i
    i++
    while (i < points.length && points[i][0] < right && points[i][1] != null) {
      if (points[i][1]! < points[low][1]!) low = i
      if (points[i][1]! > points[high][1]!) high = i
      i++
    }
    result.push(points[left])
    const a = Math.min(low, high),
      b = Math.max(low, high)
    if (a !== left) result.push(points[a])
    if (b !== a) result.push(points[b])
    if (i - 1 > b) result.push(points[i - 1])
  }
  return result
}

export type ChartMetric = Metric | 'clock' | 'memClock' | 'ecc'
interface Reading {
  ts: number
  value: number
}
interface Summary {
  min: Reading | null
  max: Reading | null
  mean: Num
  count: number
}
interface Spread {
  ts: number
  delta: number
  low: GPU
  high: GPU
  reporting: number
}
interface Analysis {
  lines: Point[][]
  frames: Sample[]
  stats: Summary[]
  gaps: number
  largest: Spread | null
}

// The small multiples share one horizontal and one vertical scale. Explicit
// breaks restart the path. A lone measurement gets a dot instead of vanishing.
export function trendPath(line: Point[], start: number, end: number, max: number) {
  const points = reduceSeries(line, start, end, 240)
  let d = ''
  for (let i = 0; i < points.length; i++) {
    const [ts, value] = points[i]
    if (value == null) continue
    const first = points[i - 1]?.[1] == null
    const x = (240 * (ts - start)) / (end - start)
    const y = 20 - (18 * value) / max
    d += (first ? 'M' : 'L') + x.toFixed(2) + ' ' + y.toFixed(2)
    if (first && points[i + 1]?.[1] == null) d += 'h0'
  }
  return d
}

// Statistics and simultaneous differences use original frames. Each decimated
// line retains different extrema, so comparing rendered points would be wrong.
export function analyzeSeries(
  sample: Sample,
  history: Sample[],
  metric: ChartMetric,
  start: number,
  end: number,
  width: number,
  visible: ReadonlySet<number> | null = new Set(sample.gpus.map((g) => g.index)),
): Analysis {
  const points = sample.gpus.map(() => [] as Point[])
  const stats: Summary[] = sample.gpus.map(() => ({ min: null, max: null, mean: null, count: 0 }))
  const frames: Sample[] = []
  let largest: Spread | null = null
  let gaps = 0
  let previous: Sample | undefined
  function append(frame: Sample) {
    if (
      frame.ts < start ||
      frame.ts > end ||
      frame.ts > sample.ts ||
      (frame.ts === sample.ts && frame !== sample) ||
      frame.host !== sample.host ||
      !!frame.demo !== !!sample.demo ||
      (previous && frame.ts <= previous.ts)
    )
      return
    const gap = previous && frame.ts - previous.ts > 1500 * Math.max(previous.interval, frame.interval)
    if (gap) gaps++
    frames.push(frame)
    let low = Infinity,
      high = -Infinity,
      lowIndex = -1,
      highIndex = -1,
      reporting = 0
    for (let i = 0; i < sample.gpus.length; i++) {
      const gpu = sample.gpus[i]
      const current = matchingDevice(gpu, frame)
      if (gap && previous) points[i].push([(frame.ts + previous.ts) / 2, null])
      const raw = current?.[metric]
      const value = raw != null && Number.isFinite(raw) ? raw : null
      points[i].push([frame.ts, value])
      if (value == null || !visible?.has(gpu.index)) continue
      const s = stats[i]
      s.count++
      s.mean = s.mean == null ? value : s.mean + (value - s.mean) / s.count
      if (!s.min || value < s.min.value) s.min = { ts: frame.ts, value }
      if (!s.max || value > s.max.value) s.max = { ts: frame.ts, value }
      reporting++
      if (value < low) {
        low = value
        lowIndex = i
      }
      if (value >= high) {
        high = value
        highIndex = i
      }
    }
    if (reporting >= 2 && (!largest || high - low > largest.delta)) {
      largest = {
        ts: frame.ts,
        delta: high - low,
        low: sample.gpus[lowIndex],
        high: sample.gpus[highIndex],
        reporting,
      }
    }
    previous = frame
  }
  for (const frame of history) append(frame)
  append(sample)
  return {
    lines: points.map((line) => reduceSeries(line, start, end, width)),
    frames,
    stats,
    gaps,
    largest,
  }
}

export function buildSeries(
  sample: Sample,
  history: Sample[],
  metric: ChartMetric,
  start: number,
  end: number,
  width: number,
) {
  return analyzeSeries(sample, history, metric, start, end, width, null).lines
}
