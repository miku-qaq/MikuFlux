import type { Sample } from './types.ts'
import { reduceSeries, type Point } from './views/metrics.ts'

// Preserve the timestamp of each extremum. Never connect different counter families,
// replacement GPUs or unrelated runs across a telemetry gap.
export function waveform(rows: Sample[], index: number, start: number, width: number) {
  const util: Point[] = [],
    tx: Point[] = []
  let last = 0,
    lastInterval = 0,
    previous: string | undefined,
    nv = false
  for (const row of rows) {
    const g = row.gpus.find((v) => v.index === index)
    const id = g?.uuid ?? g?.name
    const useNV = g?.nvTx != null
    const gap = last && (row.ts - last > Math.max(lastInterval, row.interval) * 1500 || id !== previous)
    if (gap) util.push([(last + row.ts) / 2, null])
    if (gap || (last && useNV !== nv)) tx.push([(last + row.ts) / 2, null])
    util.push([row.ts, g?.util ?? null])
    const value = g?.nvTx ?? g?.tx
    tx.push([row.ts, value == null ? null : Math.min(100, value / (useNV ? 1000 : 320))])
    last = row.ts
    lastInterval = row.interval
    previous = id
    nv = useNV
  }
  return [util, tx].map((points) => {
    let path = '',
      needMove = true
    for (const [ts, v] of reduceSeries(points, start, start + width, 1000)) {
      if (v == null) {
        needMove = true
        continue
      }
      path +=
        (needMove ? 'M' : 'L') +
        (((ts - start) * 1000) / width).toFixed(2) +
        ' ' +
        (22 - 0.2 * v).toFixed(2) +
        (needMove ? 'h.1' : '')
      needMove = false
    }
    return path
  })
}
