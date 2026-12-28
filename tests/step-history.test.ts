import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Observation } from '../src/types.ts'
import { nearestStep, scalePrecision, shortMetric, stepCurve } from '../src/views/stepHistoryData.ts'

const logged: Observation = {
  started: 1,
  scope: 'owner',
  step: 10,
  stepScope: 'matched',
  series: [
    { step: 0, loss: 2, lr: 0 },
    { step: 1, loss: 1.5 },
    { step: 2, lr: 1e-5 },
    { step: 3, loss: 1.25 },
    { step: 9, loss: 1 },
    { step: 10, loss: 0 },
  ],
}
test('Axis precision distinguishes close losses or falls back to extrema labels', () => {
  const digits = scalePrecision(1.000021, 1.000023)
  assert.ok(digits)
  assert.notEqual(shortMetric(1.000021, digits), shortMetric(1.000023, digits))
  assert.equal(scalePrecision(1, 1 + Number.EPSILON), undefined)
})

test('Step plots use log ordinals, handle zero and break on missing losses or skipped steps', () => {
  const curve = stepCurve(logged)!
  assert.equal(curve.count, 5)
  assert.equal(curve.delta, -2)
  assert.deepEqual(
    curve.points.map((p) => p.x),
    [0, 10, 20, 30, 90, 100],
  )
  assert.deepEqual(
    curve.points.map((p) => p.y),
    [10, 30, undefined, 40, 50, 90],
  )
  assert.equal(curve.path.replace(/[^ML]/g, ''), 'MLMML')
  assert.equal(curve.points[0].lr, 0)
  assert.equal(curve.points[1].lr, undefined)
  assert.equal(nearestStep(curve, 18), 2)
  assert.equal(nearestStep(curve, 44), 3)
  assert.equal(nearestStep(curve, 72), 4)
  assert.equal(nearestStep(curve, 110), 5)
})

test('Shared outputs, unbounded batches and inconsistent step ranges cannot drive a series', () => {
  for (const patch of [
    { scope: 'other' },
    { scope: 'unknown' },
    { stepScope: 'mismatch' },
    { rank: 1, world: 2, stepScope: undefined },
    { step: 9 },
    { step: undefined },
    { series: undefined },
    { series: [] },
    { series: [{ step: 10, loss: 2 }] },
    {
      series: [
        { step: -1, loss: 2 },
        { step: 10, loss: 1 },
      ],
    },
    {
      series: [
        { step: 1.5, loss: 2 },
        { step: 10, loss: 1 },
      ],
    },
    {
      series: [
        { step: 1, loss: 2 },
        { step: 1, loss: 1 },
        { step: 10, loss: 1 },
      ],
    },
    {
      series: [
        { step: 11, loss: 2 },
        { step: 10, loss: 1 },
      ],
    },
    {
      series: [
        { step: 1, loss: NaN },
        { step: 10, loss: 1 },
      ],
    },
    {
      series: [
        { step: 1, loss: 2 },
        { step: 10, lr: 0.1 },
      ],
    },
    { step: 32, series: Array.from({ length: 33 }, (_, step) => ({ step, loss: step })) },
  ] satisfies Partial<Observation>[])
    assert.equal(stepCurve({ ...logged, ...patch }), undefined)
})

test('Delta uses measured endpoints and the same-value case stays centered even near MAX_SAFE_INTEGER', () => {
  const last = Number.MAX_SAFE_INTEGER
  const curve = stepCurve({
    ...logged,
    step: last,
    loss: 2,
    series: [
      { step: last - 3 },
      { step: last - 2, loss: 0 },
      { step: last - 1, loss: 0 },
      { step: last, lr: 0 },
    ],
  })!
  assert.deepEqual(
    curve.points.map((p) => p.y),
    [undefined, 50, 50, undefined],
  )
  assert.equal(curve.start.step, last - 2)
  assert.equal(curve.end.step, last - 1)
  assert.equal(curve.delta, 0)
  assert.equal(shortMetric(undefined), '—')
  assert.equal(shortMetric(0), '0')
  assert.equal(Number(shortMetric(1e-12)), 1e-12)
})
