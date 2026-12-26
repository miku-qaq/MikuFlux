import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { demoSample } from '../src/demo.ts'
import { buildSeries, elapsed, filterProcesses, reduceSeries, type Point } from '../src/views/metrics.ts'
import { importTrace, overlap, parseTrace } from '../src/views/traceParser.ts'

const sample = (ts: number) => demoSample('atlas-01', 2, 'compute', ts)

test('Chart separates missing points, replacement cards, gaps, future instants, demo and host', () => {
  const a = sample(1000)
  const b = sample(2000)
  b.gpus[0].util = null
  const c = sample(3000)
  c.gpus[0].uuid = 'different'
  const active = sample(7000)
  const frames = [
    a,
    b,
    c,
    { ...sample(4000), host: 'other' },
    { ...sample(5000), demo: false },
    active,
    sample(8000),
  ]
  const [first, second] = buildSeries(active, frames, 'util', 500, 9000, 500)
  assert.deepEqual(first, [
    [1000, a.gpus[0].util],
    [2000, null],
    [3000, null],
    [5000, null],
    [7000, active.gpus[0].util],
  ])
  assert.deepEqual(
    second.map((p) => p[1]),
    [a.gpus[1].util, b.gpus[1].util, c.gpus[1].util, null, active.gpus[1].util],
  )
  assert.deepEqual(buildSeries(active, frames, 'util', 2000, 3000, 500)[0], [
    [2000, null],
    [3000, null],
  ])
})

test('Chart retains both temporal extrema, run boundaries and nulls within a single pixel', () => {
  const values: Point[] = [1, 3, 8, 4, 0, 3, null, null, 6, 2, 8, 7].map((v, i) => [i, v])
  assert.deepEqual(reduceSeries(values, 0, 12, 1), [
    [0, 1],
    [2, 8],
    [4, 0],
    [5, 3],
    [6, null],
    [8, 6],
    [9, 2],
    [10, 8],
    [11, 7],
  ])
})

test('Process filters preserve zero and missing values and never assume a missing user is the owner', () => {
  const s = sample(8000)
  const [p, q, r] = s.processes!
  p.user = null
  p.memory = null
  q.memory = 0
  s.processes = [p, q, r]
  const filters = { self: false, search: '', user: '', gpu: '', descending: true }
  assert.deepEqual(filterProcesses(s, filters), [r, q, p])
  assert.deepEqual(filterProcesses(s, { ...filters, descending: false }), [q, r, p])
  assert.deepEqual(filterProcesses(s, { ...filters, self: true, gpu: '0' }), [q])
  assert.deepEqual(filterProcesses(s, { ...filters, search: '--LOCAL-RANK 1' }), [r])
  assert.deepEqual(filterProcesses({ ...s, user: null }, { ...filters, self: true }), [])
  assert.equal(elapsed(90060), '25:01:00')
  assert.equal(elapsed(null), '—')
})

const event = (name: string, ts: number, dur: number, device = 0, stream = 1) => ({
  ph: 'X',
  cat: 'kernel',
  name,
  ts,
  dur,
  pid: 10,
  tid: 5,
  args: { device, stream },
})
test('Trace pairs synchronous B/E events per thread, retains rank zero and excludes malformed entries', () => {
  const data = parseTrace({
    distributedInfo: { rank: 0 },
    displayTimeUnit: 'ns',
    traceEvents: [
      { name: 'Forward', ph: 'B', pid: 1, tid: 1, ts: 5 },
      { name: 'MoE Dispatch', ph: 'B', pid: 1, tid: 1, ts: 6 },
      { name: 'AllToAll', ph: 'B', pid: 1, tid: 2, ts: 8 },
      { ph: 'E', pid: 1, tid: 1, ts: 10 },
      { ph: 'E', pid: 1, tid: 2, ts: 15 },
      { ph: 'E', pid: 1, tid: 1, ts: 20 },
      { ph: 'E', ts: 50 },
      event('GEMM', 5, -1),
      { ph: 'M' },
      { ph: 'B', ts: 25, name: 'unclosed' },
    ],
  })
  assert.equal(data.origin, 5)
  assert.equal(data.duration, 15)
  assert.equal(data.skipped, 4)
  assert.deepEqual(
    data.events.map((e) => [e.op, e.start, e.end, e.rank]),
    [
      ['Forward', 0, 15, '0'],
      ['MoE Dispatch', 1, 5, '0'],
      ['All-to-All', 3, 10, '0'],
    ],
  )
  assert.throws(() => parseTrace({ foo: 'bar' }), /format/)
  assert.throws(() => parseTrace([{ ph: 'X', ts: null, dur: 10 }]), /empty/)
})
test('Overlap unions overlapping windows on a device, excludes CPU launches and unaligned ranks', () => {
  const { events } = parseTrace([
    event('ampere_sgemm', 10, 9),
    event('flash_attention', 16, 4, 0, 2),
    event('ncclDevKernel_AllReduce', 12, 10, 0, 3),
    event('ncclDevKernel_AllGather', 13, 4, 0, 4),
    event('ReduceScatter', 20, 5, 0, 4),
    event('ncclDevKernel_AllGather', 20, 80, 1, 5),
    { ...event('ncclDevKernel_AllGather', 20, 100, 0), rank: 1 },
    { ...event('GEMM', 15, 10), cat: 'cpu_op' },
    { ...event('GEMM', 15, 10), pid: 11 },
  ])
  assert.deepEqual(overlap(events), { communication: 13, shared: 8, ratio: 8 / 13, comparable: 1 })
  assert.deepEqual(overlap(events, 5, 11), { communication: 6, shared: 5, ratio: 5 / 6, comparable: 1 })
  assert.equal(overlap(events, 15).ratio, null)
})
test('Trace names are classified from explicit labels only', () => {
  const names = [
    'ncclSend',
    'ncclRecv',
    'Optimizer.step',
    'TokenCombine',
    'Pipeline Bubble',
    'CUDA memcpy',
    'Backward',
    'All_to_All',
  ]
  const { events } = parseTrace(names.map((n, i) => event(n, i, 1)))
  assert.deepEqual(
    events.map((e) => e.op),
    [
      'Send/Receive',
      'Send/Receive',
      'Optimizer Step',
      'MoE Combine',
      'Pipeline Bubble',
      'Other',
      'Backward',
      'All-to-All',
    ],
  )
})
test('Trace imports local JSON and gzip with the same semantics', async () => {
  const text = JSON.stringify([event('GEMM', 100, 8, 0, 0)])
  const plain = await importTrace(new File([text], 'trace.json'))
  const compressed = await importTrace(new File([new Uint8Array(gzipSync(text))], 'trace.json.gz'))
  assert.deepEqual(plain, compressed)
  assert.equal(plain.events[0].stream, '0')
  assert.equal(plain.events[0].device, '0')
})
