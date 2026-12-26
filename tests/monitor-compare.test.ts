import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoSample } from '../src/demo.ts'
import { analyzeSeries, timeLabel, trendPath, filterProcesses, processSummary } from '../src/views/metrics.ts'

function frame(n: number, values: Array<number | null>) {
  const s = demoSample('atlas-01', values.length, 'compute', 1000 * n)
  s.gpus.forEach((gpu, i) => {
    gpu.util = values[i]
  })
  return s
}

test('Same-frame differences are measured before per-line decimation', () => {
  const rows = [0, 1, 3, 70, 95, 100, 75, 55, 40, 30, 10, 7].map((v, i) => frame(i, [v, i === 3 ? 10 : v]))
  const data = analyzeSeries(rows.at(-1)!, rows, 'util', 0, 12000, 1)
  assert.equal(data.frames.length, rows.length)
  assert.ok(data.lines.every((line) => line.every((point) => point[0] !== 3000)))
  assert.equal(data.largest?.ts, 3000)
  assert.equal(data.largest?.delta, 60)
  assert.equal(data.largest?.high.index, 0)
  assert.equal(data.largest?.low.index, 1)
  assert.deepEqual(data.stats[0].max, { value: 100, ts: 5000 })
  assert.deepEqual(data.stats[1].min, { value: 0, ts: 0 })
  assert.equal(data.stats[0].count, 12)
})

test('The comparison excludes hidden devices, missing fields and the far side of a playback cursor', () => {
  const current = frame(7, [null, 30, null, 0])
  const rows = [
    frame(1, [100, 40, 10, 10]),
    frame(2, [1, 0, 0, 40]),
    { ...frame(3, [1, 1, 0, 90]), host: 'other' },
    { ...frame(4, [1, 1, 99, 0]), demo: false },
    frame(7, [100, 100, 100, 100]),
    frame(8, [1, 0, 0, 99]),
  ]
  const data = analyzeSeries(current, rows, 'util', 0, 9000, 400, new Set([1, 2, 3]))
  assert.deepEqual(
    data.frames.map((f) => f.ts),
    [1000, 2000, 7000],
  )
  assert.equal(data.frames.at(-1), current)
  assert.equal(data.gaps, 1)
  assert.equal(data.largest?.delta, 40)
  assert.equal(data.largest?.ts, 2000)
  assert.equal(data.largest?.reporting, 3)
  assert.equal(data.stats[0].count, 0)
  assert.equal(data.stats[2].count, 2)
  assert.equal(data.stats[2].mean, 5)
  assert.equal(data.stats[3].min?.value, 0)
  assert.equal(analyzeSeries(current, rows, 'util', 0, 9000, 400, new Set([3])).largest, null)
})

test('Replacement cards, changed bus IDs and missing spans never provide peaks', () => {
  const a = frame(0, [80, 100]),
    b = frame(1, [null, null]),
    c = frame(2, [33, 52])
  a.gpus[0].uuid = 'another-device'
  a.gpus[1].uuid = null
  c.gpus[1].uuid = null
  a.gpus[1].bus = 'other-bus'
  const absent = analyzeSeries(c, [a, b], 'util', 0, 1500, 100)
  assert.equal(absent.largest, null)
  assert.deepEqual(absent.stats[1], { min: null, max: null, mean: null, count: 0 })
  const series = analyzeSeries(c, [a, b], 'util', 0, 3000, 100)
  assert.equal(series.stats[0].max?.value, 33)
  assert.equal(series.stats[1].max?.value, 52)
  assert.equal(series.stats[1].count, 1)
})

test('Individual trend lines retain breaks and isolated zeros, with the same scale on each card', () => {
  const line = trendPath(
    [
      [0, 0],
      [1000, null],
      [2000, 25],
      [3000, 100],
    ],
    0,
    3000,
    100,
  )
  assert.equal(line, 'M0.00 20.00h0M160.00 15.50L240.00 2.00')
  assert.equal(
    trendPath(
      [
        [0, null],
        [1000, null],
      ],
      0,
      1000,
      100,
    ),
    '',
  )
})

test('Show precise local dates and times for windows across midnight', () => {
  const origin = new Date(2026, 0, 1, 0, 0, 0, 125).getTime()
  assert.equal(timeLabel(origin, origin, true), '00:00:00.125')
  assert.equal(timeLabel(origin - 1000, origin, true), '12-31 23:59:59.125')
})

test('Cross-device PIDs count once, allocations sum independently and unknown owners remain selectable', () => {
  const s = frame(5, [1, 1])
  const p = s.processes![0]
  const rows = (s.processes = [
    { ...p, memory: 0 },
    { ...p, gpu: 1, memory: 4608 },
    { ...p, user: null, pid: p.pid + 1, memory: null },
  ])
  const filters = { search: '', user: '', gpu: '', descending: true, self: false }
  const summary = processSummary(filterProcesses(s, filters))
  assert.deepEqual(summary, { pids: 2, devices: 2, memory: 4608, missing: 1 })
  assert.deepEqual(filterProcesses(s, { ...filters, user: null }), [rows[2]])
  assert.deepEqual(filterProcesses(s, { ...filters, user: null, self: true }), [rows[1], rows[0]])
  assert.deepEqual(filterProcesses(s, { ...filters, gpu: '0', user: s.user }), [rows[0]])
  assert.equal(processSummary([rows[2]]).memory, null)
  assert.equal(processSummary([rows[0]]).memory, 0)
})
