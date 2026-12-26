import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  deviceAtSample,
  limit,
  startFeed,
  updateFeed,
  viewRun,
  sameHostSampleIndex,
} from '../src/views/liveTrace.ts'
import type { StreamMessage } from '../src/desktop'
import type { Sample } from '../src/types'
import { parseTrace, overlap } from '../src/views/traceParser.ts'
import { routes, currentRoute } from '../src/views/routing.ts'

const epoch = 1_750_000_000_000
const host = 'test.invalid'
const event = {
  name: 'Forward',
  ph: 'X',
  ts: epoch * 1000,
  dur: 1100,
  args: { run: 'alpha', rank: 0, layer: 0, step: 1 },
}
const msg: StreamMessage = { type: 'traceStream', host, id: 3, status: 'live', events: [event] }
test('Stream identity, reset, pending replies, waiting, dropped and bounded records', () => {
  const state = startFeed(host, 3)
  for (const data of [{ host: 'other' }, { id: 1 }])
    assert.equal(updateFeed(state, { ...msg, ...data }, 1), state)
  let f = updateFeed(
    state,
    { ...msg, events: [event, { ...event, dur: 0 }, null, { ...event, ts: 1 }], dropped: 5 },
    42,
  )
  assert.equal(f.dropped, 8)
  assert.equal(f.received, 42)
  assert.equal(f.records.length, 1)
  f = updateFeed(f, { ...msg, events: [] }, 59)
  assert.equal(f.received, 42, 'An empty heartbeat must not make stale events look fresh')
  for (let i = 0; i < limit / 256; i++) f = updateFeed(f, { ...msg, events: Array(256).fill(event) }, 63)
  assert.equal(f.records.length, limit)
  assert.equal(f.evicted, 1)
  f = updateFeed(f, { ...msg, status: 'reset', reason: 'rotated' }, 66)
  assert.equal(f.records.length, 0)
  assert.equal(f.resets, 1)
  assert.equal(f.received, undefined)
  for (const status of ['stopped', 'error'] as const) {
    const done = updateFeed(f, { ...msg, status }, 70)
    assert.equal(updateFeed(done, msg, 79), done)
  }
})
test('Do not combine runs. Pinned runs remain pinned even after their last row is evicted', () => {
  const batch = [
    event,
    { ...event, ts: event.ts + 1, dur: 2500, args: { run: 'beta' } },
    { ...event, name: 'Backward', ts: event.ts + 2000 },
  ]
  const f = updateFeed(startFeed(host, 3), { ...msg, events: batch }, 1)
  const latest = viewRun(f.records)
  assert.equal(latest.run, 'alpha')
  assert.equal(latest.recent?.[0].name, 'Backward')
  assert.equal(latest.cursor, 2550)
  assert.equal(viewRun(f.records, 'beta').raw.length, 1)
  assert.equal(viewRun(f.records, 'gone').data, undefined)
})
test('Same-host timestamp matching excludes future, stale, wrong-source and discontinuous data', () => {
  const row = (t: number) => ({ host, ts: epoch + 9200 + t, remoteTs: epoch + t, interval: 1 }) as Sample
  const index = sameHostSampleIndex(
    [row(0), row(900), { ...row(1000), demo: true }, { ...row(1100), host: 'other' }, row(2600)],
    host,
  )
  assert.equal(index(epoch * 1000 - 1), undefined)
  assert.equal(index((epoch + 1101) * 1000)?.ts, epoch + 10100)
  assert.equal(index((epoch + 1901) * 1000), undefined)
  assert.equal(sameHostSampleIndex([row(40), row(32)], host)(epoch * 1000 + 50000), undefined)
})
test('Only an unambiguous full device UUID selects a GPU in the matched hardware frame', () => {
  const id = 'GPU-' + '01234567-89ab-cdef-0123-456789abcdef'
  const other = id.replace('89ab', '0000')
  const g = { vendor: 'NVIDIA', index: 3, uuid: id }
  const row = { gpus: [{ ...g, index: 0, uuid: other }, g] } as Sample
  assert.equal(deviceAtSample(row, [id, id]), 3)
  assert.equal(deviceAtSample(row, [other]), 0)
  assert.equal(deviceAtSample(row, [id.toUpperCase(), id]), 3)
  for (const values of [[], ['0'], ['3'], [id, ''], [other, id], [id.slice(0, 12)], ['MIG-' + id]]) {
    assert.equal(deviceAtSample(row, values), undefined)
  }
  row.gpus[0].uuid = id.toUpperCase()
  assert.equal(deviceAtSample(row, [id]), undefined)
})
test('Recorded Gloo run has two ranks, real host intervals, three steps, local and remote routes', () => {
  const input = JSON.parse(readFileSync('src/recordings/gloo-moe.json', 'utf8'))
  const data = parseTrace(input)
  assert.equal(data.skipped, 0)
  assert.equal(data.events.filter((e) => e.loss != null).length, 6)
  assert.equal(overlap(data.events).ratio, null)
  assert.equal(data.events.filter((e) => e.op === 'All-to-All').length, 30)
  const bundles = routes(data.events)
  assert.equal(bundles.length, 3)
  for (const [i, b] of bundles.entries()) {
    assert.equal(currentRoute(bundles, b.start), i)
    assert.equal(b.total, 128)
    assert.equal(b.sources.get('0'), 64)
    assert.equal(b.sources.get('1'), 64)
    assert.equal(b.destinations.size, 4)
    assert.equal(b.edges.size, 8)
    assert.ok(b.remote > 0 && b.remote < 128)
  }
})
test('Rank-local expert numbers are distinct, disjoint jobs, groups and layers never merge', () => {
  const args = { run: 'job', step: 0, rank: 0, peer: 0, expert: 0, group: 'a', tokens: 2, layer: 0 }
  const fields = [
    {},
    { peer: 1 },
    { step: 1 },
    { group: 'b' },
    { layer: 1 },
    { run: 'new' },
    { run: '' },
    { tokens: -3 },
    { tokens: 1.5 },
    { tokens: '2' },
    { tokens: 0 },
  ]
  const data = parseTrace(
    fields.map((extras) => ({ ...event, name: 'MoE Dispatch', args: { ...args, ...extras } })),
  )
  const bundles = routes(data.events)
  assert.equal(bundles.length, 5)
  assert.equal(bundles[0].destinations.size, 2)
  assert.equal(bundles[0].total, 4)
  assert.equal(bundles[0].remote, 2)
})
