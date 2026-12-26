import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoSample } from '../src/demo.ts'
import { loadPulse, pulseHit } from '../src/views/pulse.ts'

const origin = 1_700_000_000_000
function sample(second: number, util: number | null, interval = 1) {
  const s = demoSample('atlas-01', 2, 'idle', origin + second * 1000, interval)
  s.gpus[0].util = util
  return s
}

test('Pulse stays on the displayed frame, includes the exact 60 s boundary and never leaks live data', () => {
  const paused = sample(60, 0)
  const rows = [sample(-1, 99), sample(0, 48), sample(56, 34), sample(60, 91), sample(61, 95)]
  const result = loadPulse(rows, paused, paused.gpus[0])
  assert.deepEqual([result.start, result.end], [origin, paused.ts])
  assert.deepEqual(
    result.points.map((p) => p.values.util),
    [48, 34, 0],
  )
  assert.deepEqual(result.peaks.util, { value: 48, ts: origin })
  assert.deepEqual(loadPulse(rows.slice(0, 3), paused, paused.gpus[0]), result)
})

test('Missing counters stay independent of measured zero and a repeated peak seeks the last actual hit', () => {
  const a = sample(0, 0)
  const b = sample(10, null)
  const c = sample(20, 0)
  a.gpus[0].tx = null
  a.gpus[0].rx = 15.5
  b.gpus[0].rx = null
  b.gpus[0].tx = 40
  c.gpus[0].tx = null
  a.gpus[0].memUtil = null
  b.gpus[0].memUtil = NaN
  c.gpus[0].memUtil = -1
  const { peaks, points, busMax } = loadPulse([a, b, c], c, c.gpus[0])
  assert.deepEqual(peaks, {
    util: { ts: c.ts, value: 0 },
    memUtil: null,
    rx: { ts: a.ts, value: 15.5 },
    tx: { ts: b.ts, value: 40 },
  })
  assert.equal(busMax, 40)
  assert.deepEqual(points[1].values, { util: null, memUtil: null, rx: null, tx: 40 })
})

test('No samples or peak jumps across a dropout, foreign source, card replacement or reassigned slot', () => {
  const first = sample(0, 25, 10)
  const other = sample(10, 95)
  other.host = 'another'
  const real = sample(11, 96)
  real.demo = false
  const swapped = sample(12, 97)
  swapped.gpus[0].uuid = 'different'
  const moved = sample(13, 98)
  moved.gpus[0].index = 5
  const gone = sample(14, 99)
  gone.gpus.shift()
  const last = sample(60, 0, 10)
  const rows = [first, other, real, swapped, moved, gone, last]
  const { peaks, points } = loadPulse(rows, last, last.gpus[0])
  assert.equal(points.length, 2)
  assert.equal(peaks.util?.value, 25)
  assert.equal(pulseHit(points, origin + 750)?.ts, first.ts)
  assert.equal(pulseHit(points, origin + 12_000), undefined)
  assert.equal(pulseHit(points, last.ts - 500)?.ts, last.ts)
  assert.equal(loadPulse(rows, last, last.gpus[1]).peaks.util?.value, 0)
})

test('UUID-less accelerators need a matching name and bus, and the only sample can be all missing', () => {
  const a = sample(1, 80)
  const b = sample(2, 90)
  const c = sample(3, null)
  for (const row of [a, b, c]) row.gpus[0].uuid = null
  a.gpus[0].name = 'other model'
  b.gpus[0].bus = 'another bus'
  Object.assign(c.gpus[0], { memUtil: null, rx: null, tx: null })
  const p = loadPulse([a, b, c], c, c.gpus[0])
  assert.deepEqual(p.peaks, { util: null, memUtil: null, rx: null, tx: null })
  assert.equal(p.busMax, 0)
  assert.equal(p.points.length, 1)
  assert.deepEqual(p, loadPulse([], c, c.gpus[0]))
})
