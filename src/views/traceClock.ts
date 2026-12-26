import type { Span } from './traceParser.ts'

// Events arrive sorted by start time. Count the union of the selected
// intervals once even if a kernel and its parent span overlap.
export function traceClock(events: Pick<Span, 'start' | 'end'>[], start: number, end: number) {
  const spans: { begin: number; end: number; offset: number }[] = []
  let total = 0
  for (const event of events) {
    const a = Math.max(event.start, start),
      b = Math.min(event.end, end)
    if (a >= b) continue
    const last = spans.at(-1)
    if (!last || a > last.end) {
      spans.push({ begin: a, end: b, offset: total })
      total += b - a
    } else if (b > last.end) {
      total += b - last.end
      last.end = b
    }
  }
  function find(t: number, elapsed: boolean) {
    let lo = 0,
      hi = spans.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      const s = spans[mid]
      if ((elapsed ? s.offset + (s.end - s.begin) : s.end) <= t) lo = mid + 1
      else hi = mid
    }
    return spans[lo]
  }
  return {
    total,
    offset: (time: number) => {
      const span = find(time, false)
      return span ? span.offset + Math.max(0, time - span.begin) : total
    },
    time: (offset: number) => {
      const span = find(offset, true)
      return span ? Math.min(span.end, span.begin + Math.max(0, offset - span.offset)) : end
    },
  }
}

// Allocate one unit per explicitly marked step. A selected range that cuts
// through a marker, overlaps two steps, or contains unassigned intervals
// cannot be represented this way without losing recorded work.
export function equalStepClock(
  events: Pick<Span, 'start' | 'end'>[],
  steps: { marker: Pick<Span, 'start' | 'end'> }[],
  start: number,
  end: number,
) {
  if (steps.length < 2) return
  let previous = start
  for (const { marker } of steps) {
    if (!(previous <= marker.start && marker.start < marker.end && marker.end <= end)) return
    previous = marker.end
  }
  let index = 0
  for (const event of events) {
    while (index < steps.length && steps[index].marker.end <= event.start) index++
    const marker = steps[index]?.marker
    if (!marker || event.start < marker.start || event.end > marker.end) return
  }
  return {
    total: steps.length,
    offset: (t: number) => {
      let lo = 0,
        hi = steps.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (steps[mid].marker.end <= t) lo = mid + 1
        else hi = mid
      }
      const marker = steps[lo]?.marker
      return marker ? lo + Math.max(0, t - marker.start) / (marker.end - marker.start) : steps.length
    },
    time: (n: number) => {
      const i = Math.max(0, Math.floor(n)),
        m = steps[i]?.marker
      return m ? m.start + Math.max(0, n - i) * (m.end - m.start) : end
    },
  }
}
