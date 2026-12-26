import type { PhaseMark } from '../types.ts'
import type { Span } from './traceParser.ts'

export interface Step {
  marker: Span
  number: string
  phases: Span[]
}

// Only join events explicitly marked on the same process and thread. An
// autograd operator or a busy device is not a boundary between training steps.
export function trainingSteps(events: Span[]) {
  const steps: Step[] = []
  const open = new Map<string, Step>()
  for (const e of events) {
    if (e.kernel || !e.pid || !e.tid) continue
    const marker = /^(?:Training[ _-]?Step|ProfilerStep|Step)[\s#:_-]*(\d+)$/i.exec(e.name)
    if (!marker && !/^(?:Forward|Backward|Optimizer[ ._-]Step(?:#.+)?)$/i.test(e.name)) continue
    const key = JSON.stringify([e.track, e.run, e.rank, e.pid, e.tid, e.device])
    const step = open.get(key)
    if (marker) {
      if (step && e.start < step.marker.end) {
        // Nested or conflicting step labels make ownership ambiguous.
        step.phases = []
        open.delete(key)
      } else {
        const next = { marker: e, number: marker[1], phases: [] }
        steps.push(next)
        open.set(key, next)
      }
    } else if (step && e.end <= step.marker.end && e.start >= (step.phases.at(-1)?.end ?? 0)) {
      // Ignore the optimizer's nested auto-generated event inside a user range.
      step.phases.push(e)
    }
  }
  const result = steps.filter((s) => s.phases.length)
  // Simultaneous ranks cannot be represented by one sequential step diagram.
  if (result.some((s, i) => i > 0 && result[i - 1].marker.end > s.marker.start)) return []
  return result.filter((step) => step.phases.length <= 24)
}

// A remote window can start partway through a step. Offer a single-step
// replay only when the marker and all three phases survived in order.
export function lastFullStep(events: Span[]) {
  return trainingSteps(events).findLast(
    ({ phases }) =>
      phases.length === 3 &&
      /^Forward$/i.test(phases[0].name) &&
      /^Backward$/i.test(phases[1].name) &&
      /^Optimizer[ ._-]Step(?:#.+)?$/i.test(phases[2].name),
  )
}

// Only explicit, unambiguous phase ranges may drive the trace overlay.
// Kernel names and utilization never imply a model phase.
export function phaseAt(spans: Span[], index: number | undefined, cursor: number): PhaseMark | undefined {
  if (index === undefined) return
  let result: PhaseMark | undefined
  for (const span of spans) {
    if (span.kernel || !(span.start <= cursor && cursor < span.end)) continue
    const phase = /^Forward$/i.test(span.name)
      ? 'Forward'
      : /^Backward$/i.test(span.name)
        ? 'Backward'
        : /^Optimizer[ ._-]Step(?:#.+)?$/i.test(span.name)
          ? 'Optimizer Step'
          : undefined
    if (!phase) continue
    if (result) return
    result = { index, phase, progress: (cursor - span.start) / (span.end - span.start) }
  }
  return result
}

export function stepIndex(steps: Step[], cursor: number) {
  let lo = 0,
    hi = steps.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (steps[mid].marker.end <= cursor) lo = mid + 1
    else hi = mid
  }
  return Math.min(lo, steps.length - 1)
}
