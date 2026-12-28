import type { Observation } from '../types.ts'

const measurement = (n?: number) => (n != null && Number.isFinite(n) && n >= 0 && n <= 1e12 ? n : undefined)

// A series has step numbers but no event times. Keep each batch independent:
// never supplement a missing loss with the latest poll or another worker.
export function stepCurve(observation: Observation) {
  const { series, scope, step, stepScope } = observation
  if (
    scope !== 'owner' ||
    stepScope === 'mismatch' ||
    ((observation.rank != null || observation.world != null || observation.runId != null) &&
      stepScope !== 'matched') ||
    !Array.isArray(series) ||
    series.length < 2 ||
    series.length > 32 ||
    series.at(-1)?.step !== step
  )
    return
  let previous = -1
  for (const row of series) {
    if (!Number.isSafeInteger(row?.step) || row.step <= previous) return
    previous = row.step
  }
  const first = series[0].step,
    last = previous
  const values = series.flatMap((row) => {
    const loss = measurement(row.loss)
    return loss == null ? [] : [{ step: row.step, loss }]
  })
  if (values.length < 2) return
  const lo = Math.min(...values.map((v) => v.loss)),
    hi = Math.max(...values.map((v) => v.loss))
  const runs: string[] = []
  const points = series.map((row, i) => {
    const loss = measurement(row.loss)
    const x = 100 * ((row.step - first) / (last - first))
    const y = loss == null ? undefined : hi === lo ? 50 : 90 - 80 * ((loss - lo) / (hi - lo))
    if (y != null) {
      const pair = x.toFixed(4) + ' ' + y.toFixed(4)
      // Gaps in written step numbers and records without loss both break
      // the line. A single isolated measurement is drawn as a dot.
      const prev = series[i - 1]
      if (prev && row.step === prev.step + 1 && measurement(prev.loss) != null)
        runs[runs.length - 1] += 'L' + pair
      else runs.push('M' + pair)
    }
    return { step: row.step, loss, lr: measurement(row.lr), x, y }
  })
  const start = values[0],
    end = values[values.length - 1]
  return {
    points,
    path: runs.join(''),
    lo,
    hi,
    first,
    last,
    start,
    end,
    count: values.length,
    delta: end.loss - start.loss,
  }
}

export type StepCurve = NonNullable<ReturnType<typeof stepCurve>>

// Resolve the nearest recorded step on the numeric axis. Keyboard traversal
// uses record indices so sparse or visually coincident points remain reachable.
export function nearestStep(curve: StepCurve, x: number) {
  let best = 0
  for (let i = 1; i < curve.points.length; ++i)
    if (Math.abs(curve.points[i].x - x) <= Math.abs(curve.points[best].x - x)) best = i
  return best
}

export function shortMetric(value?: number, precision = 6) {
  if (value == null) return '—'
  const normal = Number(value.toPrecision(precision)).toString()
  return normal.length <= precision + 3
    ? normal
    : value.toExponential(Math.max(1, precision - 3)).replace('e+', 'e')
}

// Avoid labelling two different extrema with the same rounded number.
export function scalePrecision(lo: number, hi: number) {
  if (lo === hi) return 5
  for (let digits = 3; digits <= 7; digits++)
    if (shortMetric(lo, digits) !== shortMetric(hi, digits)) return digits
}
