import type { GPU, Sample } from '../types.ts'
import { nearestBefore } from '../model.ts'

export const windowMs = 60_000
export const pcieScale = 32_000 // MB/s, a fixed visual scale rather than a link capacity.
const valid = (n: number | null): n is number => n != null && Number.isFinite(n) && n >= 0

export function duplex(g: GPU) {
  return valid(g.rx) && valid(g.tx) ? g.rx + g.tx : null
}

// Zero is a faint recorded cell. A missing counter produces no cell at all.
export function levels(g: GPU) {
  const total = duplex(g)
  return [g.util, g.memUtil, total == null ? null : (100 * total) / pcieScale].map((value) =>
    valid(value) ? Math.min(10, Math.ceil(value / 10)) : null,
  )
}

export function trainingWindow(rows: Sample[], at: number | null) {
  const latest = rows.at(-1)?.ts ?? 0
  const start =
    at != null && at < latest - windowMs
      ? Math.max(rows[0]?.ts ?? 0, at - windowMs * 0.65)
      : latest - windowMs
  return { start, end: Math.min(start + windowMs, latest) }
}

export interface Band {
  index: number
  vendor: GPU['vendor']
  // Group cells with the same intensity into one SVG path per stripe.
  stripes: string[][]
  tip: (number | null)[]
}

export function buildBands(rows: Sample[], start: number, end: number) {
  const bands = new Map<number, Band>()
  const first = Math.max(0, nearestBefore(rows, start))
  const last = nearestBefore(rows, end)
  const scale = 6000 / Math.max(end - start, 1)
  const x = (ts: number) => Math.round(Math.max(0, Math.min(6000, (ts - start) * scale)))
  for (let i = first; i <= last; i++) {
    const frame = rows[i]
    const next = rows[i + 1]
    const limit = frame.ts + frame.interval * 1000
    // Small timing jitter within a continuous stream follows the same 1.5×
    // cutoff as lookup(). A dropped sample never stretches across a gap.
    const finish = next && next.ts - frame.ts <= frame.interval * 1500 ? next.ts : limit
    if (finish <= start || frame.ts > end) continue
    const left = x(frame.ts)
    const width = x(finish) - left
    for (const g of frame.gpus) {
      let band = bands.get(g.index)
      if (!band) {
        band = {
          index: g.index,
          vendor: g.vendor,
          stripes: Array.from({ length: 3 }, () => Array(11).fill('')),
          tip: [],
        }
        bands.set(g.index, band)
      }
      const values = levels(g)
      // The newest observation is exactly on the right edge. Give it a marker,
      // not a fabricated interval before the observation.
      if (frame.ts === end) band.tip = values
      if (width <= 0) continue
      values.forEach((level, stripe) => {
        if (level == null) return
        const y = [0, 8, 12.5][stripe]
        const height = [7, 3.5, 3.5][stripe]
        const w = Math.max(1, width - 6)
        band.stripes[stripe][level] += `M${left} ${y}h${w}v${height}h-${w}Z`
      })
    }
  }
  return [...bands.values()].sort((a, b) => a.index - b.index)
}
