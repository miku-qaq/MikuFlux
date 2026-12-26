import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTrace } from '../src/views/traceParser.ts'
import { channels, indexGroup, traceGroups } from '../src/twin/traceGroups.ts'

const span = (name: string, ts: number, dur: number, cat = 'user_annotation') => ({
  ph: 'X',
  name,
  ts,
  dur,
  cat,
  pid: 1,
  tid: 10,
})
const step = (number: number, start: number) => [
  span('Training Step ' + number, start, 100),
  span('Forward', start, 45),
  span('GEMM', start + 5, 20, 'cpu_op'),
  span('Backward', start + 45, 45),
  span('Optimizer Step', start + 90, 10),
]

test('One CPU thread expands by explicit steps and keeps the original trace time origin', () => {
  const { events } = parseTrace([
    { ...span('PyTorch Profiler (0)', 1000, 240, 'Trace'), tid: 0 },
    ...step(7, 1020),
    ...step(8, 1120),
  ])
  const { groups } = traceGroups(events, 'zh')
  assert.deepEqual(
    groups.map((g) => [g.step, g.start, g.end]),
    [
      ['7', 20, 120],
      ['8', 120, 220],
    ],
  )
  assert.deepEqual(
    groups.flatMap((g) => g.events),
    events.slice(1),
  )
  const [first, second] = groups.map(indexGroup)
  assert.equal(first(19).current, undefined)
  assert.equal(
    first(35).current,
    events.find((e) => e.kind === 'compute'),
  )
  assert.equal(first(35).eventProgress, 0.5)
  assert.equal(first(35).progress, 0.15)
  assert.equal(first(120).current, undefined)
  assert.equal(second(120).progress, 0)
  assert.equal(
    second(120).current,
    events.find((e) => e.start === 120 && e.kind === 'phase'),
  )
})

test('Compute and communication on distinct streams share a device but keep separate active intervals', () => {
  const kernel = (name: string, ts: number, dur: number, stream: number) => ({
    ...span(name, ts, dur, 'kernel'),
    tid: stream,
    args: { rank: 0, device: 0, stream },
  })
  const { events } = parseTrace([
    kernel('GEMM', 0, 40, 1),
    kernel('ncclAllReduce', 20, 30, 2),
    kernel('GEMM', 60, 20, 1),
  ])
  const { groups } = traceGroups(events, 'en')
  assert.equal(groups.length, 1)
  const at = indexGroup(groups[0])
  const active = (t: number) => at(t).lanes.filter(Boolean)
  assert.deepEqual(active(19), [events[0]])
  assert.deepEqual(active(20), [events[0], events[1]])
  assert.deepEqual(active(40), [events[1]])
  assert.deepEqual(active(50), [])
  assert.equal(at(55).current, undefined)
  assert.equal(at(60).current, events[2])
  assert.equal(at(80).current, undefined)
})

test('Rank, process, device and unassigned threads stay distinct even with matching numeric IDs', () => {
  const base = span('GEMM', 0, 10, 'kernel')
  const { events } = parseTrace([
    { ...base, args: { rank: 0, device: 0 } },
    { ...base, args: { rank: 0, device: 1 } },
    { ...base, args: { rank: 1, device: 0 } },
    { ...base, args: { rank: 0, device: 0 }, pid: 2 },
    { ...base, args: { rank: 0, stream: 0 } },
    { ...base, args: { rank: 0, stream: 0 }, tid: 11 },
    { ...base, args: { rank: 0 }, cat: 'cpu_op' },
    { ...base, args: { rank: 0 }, cat: 'cpu_op', tid: 11 },
  ])
  const { groups } = traceGroups(events, 'en')
  assert.equal(groups.length, events.length)
  assert.ok(groups.every((g) => g.events.length === 1 && g.step === undefined))
  assert.deepEqual(new Set(groups.flatMap((g) => g.events)), new Set(events))
})

test('Ambiguous, incomplete or long step sequences fall back without dropping events', () => {
  const adjacent = [...step(1, 0), ...step(2, 100)]
  const eight = Array.from({ length: 8 }, (_, i) => step(i, i * 100)).flat()
  assert.equal(traceGroups(parseTrace(eight).events, 'zh').groups.length, 8)
  for (const raw of [
    [...step(1, 0), ...step(2, 75)],
    [...adjacent, span('GEMM', 95, 10, 'cpu_op')],
    [...adjacent, span('GEMM', 210, 10, 'cpu_op')],
    adjacent.map((e) => ({ ...e, tid: undefined })),
    [...eight, ...step(8, 800)],
  ]) {
    const { events } = parseTrace(raw)
    const { groups } = traceGroups(events, 'zh')
    assert.equal(groups.length, 1)
    assert.equal(groups[0].step, undefined)
    assert.deepEqual(groups[0].events, events)
  }
})

test('Seeking across index blocks retains long surrounding spans and selects the latest active child', () => {
  const { events } = parseTrace([
    span('Forward', 0, 1000),
    span('Attention', 5, 900, 'cpu_op'),
    ...Array.from({ length: 300 }, (_, i) => span('GEMM', i * 3 + 10, 2, 'cpu_op')),
  ])
  const at = indexGroup(traceGroups(events, 'en').groups[0])
  for (const t of [880, 912, 11, 12, 432, 905, 999, 1000, 0]) {
    const live = events.filter((e) => e.start <= t && t < e.end)
    assert.deepEqual(
      at(t).lanes,
      channels.map((k) => live.findLast((e) => e.kind === k)),
    )
    assert.equal(at(t).current, live.at(-1))
  }
})
