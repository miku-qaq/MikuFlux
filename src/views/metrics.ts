import type { GPU, Metric, Num, Proc, Sample } from '../types'

export function display(value: Num | undefined, decimals = 0) {
  return value == null || !Number.isFinite(value) ? '—' : String(Number(value.toFixed(decimals)))
}
export function deviceName(gpu: GPU) {
  return (gpu.vendor === 'Ascend' ? 'NPU ' : 'GPU ') + gpu.index
}
export function matchingDevice(gpu: GPU, frame: Sample) {
  return frame.gpus.find((g) =>
    gpu.uuid ? g.uuid === gpu.uuid : g.index === gpu.index && g.name === gpu.name && !g.uuid,
  )
}
export function clock(timestamp: number) {
  const date = new Date(timestamp)
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}
export function elapsed(seconds: Num) {
  if (seconds == null || seconds < 0) return '—'
  return [seconds / 3600, (seconds / 60) % 60, seconds % 60]
    .map((n) => String(Math.floor(n)).padStart(2, '0'))
    .join(':')
}
export interface ProcessFilter {
  search: string
  user: string
  self: boolean
  gpu: string
  descending: boolean
}
export function filterProcesses(sample: Sample, filter: ProcessFilter): Proc[] {
  const q = filter.search.toLowerCase().trim()
  return (sample.processes ?? [])
    .filter((p) => {
      if (filter.self && (!sample.user || sample.user !== p.user)) return false
      if (!filter.self && filter.user && filter.user !== p.user) return false
      if (filter.gpu && String(p.gpu) !== filter.gpu) return false
      return !q || [p.pid, p.user, p.name, p.command].join(' ').toLowerCase().includes(q)
    })
    .sort((a, b) => {
      if (a.memory == null || b.memory == null) return Number(a.memory == null) - Number(b.memory == null)
      return filter.descending ? b.memory - a.memory : a.memory - b.memory
    })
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

// Do not silently splice a replacement GPU, a sibling server, demo data or a
// sample newer than the global playback cursor into the same line.
export function buildSeries(
  sample: Sample,
  history: Sample[],
  metric: Metric,
  start: number,
  end: number,
  width: number,
) {
  const points = sample.gpus.map(() => [] as Point[])
  let previous: Sample | undefined
  function append(frame: Sample) {
    if (
      frame.ts < start ||
      frame.ts > end ||
      frame.ts > sample.ts ||
      frame.host !== sample.host ||
      !!frame.demo !== !!sample.demo ||
      (previous && frame.ts <= previous.ts)
    )
      return
    const gap = previous && frame.ts - previous.ts > 1500 * Math.max(previous.interval, frame.interval)
    for (let i = 0; i < sample.gpus.length; i++) {
      const gpu = sample.gpus[i]
      const current = matchingDevice(gpu, frame)
      if (gap && previous) points[i].push([(frame.ts + previous.ts) / 2, null])
      points[i].push([frame.ts, current?.[metric] ?? null])
    }
    previous = frame
  }
  for (const frame of history) append(frame)
  append(sample)
  return points.map((line) => reduceSeries(line, start, end, width))
}
