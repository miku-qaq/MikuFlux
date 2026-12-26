import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseTrace } from '../src/views/traceParser.ts'
import { peerDirection, scheduleAt, scheduleLanes, schedules } from '../src/views/schedule.ts'
import { trainingSteps } from '../src/views/traceSteps.ts'

const call = (name: string, ts: number, dur: number, extra: Record<string, unknown> = {}) => ({
  name,
  ts,
  dur,
  ph: 'X',
  cat: 'user_annotation',
  pid: 2,
  tid: 3,
  args: { run: 'trial', parallel: 'PP', rank: 0, step: 0, ...extra },
})
function grouped(...rows: ReturnType<typeof call>[]) {
  return schedules(parseTrace(rows).events)
}
function recording(mode: string) {
  const file = new URL('../src/recordings/gloo-' + mode + '.json', import.meta.url)
  return parseTrace(JSON.parse(readFileSync(file, 'utf8')))
}

test('Require explicit PP or TP, and show host calls only', () => {
  const groups = grouped(
    call('Forward PP', 0, 5, { parallel: undefined }),
    call('Backward', 5, 5, { parallel: 'DP' }),
    call('AllReduce', 12, 8, { parallel: 'EP' }),
    call('Pipeline Bubble', 24, 9),
    { ...call('AllReduce', 35, 7, { parallel: 'TP' }), cat: 'kernel' },
    call('Training Step 1', 43, 8),
  )
  assert.equal(groups.length, 0)
})

test('Scopes keep recorded offsets, separate unrelated runs and do not join unnamed jobs', () => {
  const groups = grouped(
    call('Forward', 10, 12),
    call('Forward', 18, 6, { rank: 1 }),
    call('Backward', 26, 9, { rank: 1, run: 'other' }),
    call('Backward', 34, 8, { parallel: 'TP' }),
    call('Forward', 42, 6, { step: 1 }),
    call('Forward', 49, 3, { rank: 0, run: undefined }),
    call('Forward', 49, 4, { rank: 1, run: undefined }),
  )
  assert.equal(groups.length, 6)
  assert.equal(groups[0].step, '0')
  assert.deepEqual(
    groups[0].calls.map((c) => c.event.start),
    [0, 8],
  )
  assert.equal(scheduleLanes(groups[0].calls, false).length, 2)
  assert.equal(scheduleAt(groups, 31), groups[2])
  assert.equal(scheduleAt(groups, 32), groups[3])
  assert.equal(scheduleAt(groups, -1), groups[0])
})

test('Forward envelopes, child calls and backward passes retain original intervals and gaps', () => {
  const [s] = grouped(
    call('Forward', 0, 20, { microbatch: 0 }),
    call('Send/Receive · send activation', 15, 4, { microbatch: 0, peer: 1 }),
    call('Forward', 31, 25, { microbatch: 1 }),
    call('Backward', 65, 10, { microbatch: 1 }),
    call('Send/Receive · receive gradient', 66, 2, { microbatch: 1, peer: 1 }),
    call('Backward', 81, 8, { microbatch: 0 }),
  )
  assert.deepEqual(s.batches, ['0', '1'])
  const [lane] = scheduleLanes(s.calls, false)
  assert.equal(lane.tracks.length, 2)
  assert.deepEqual(
    lane.tracks[0].map(({ event: e }) => [e.start, e.end]),
    [
      [0, 20],
      [31, 56],
      [65, 75],
      [81, 89],
    ],
  )
  assert.deepEqual(lane.tracks[1].map(peerDirection), ['Rank 0 → 1', 'Rank 1 → 0'])
  const byBatch = scheduleLanes(s.calls, true)
  assert.deepEqual(
    byBatch.map((r) => r.batch),
    ['0', '1'],
  )
  assert.deepEqual(
    byBatch[0].tracks[0].map((c) => c.event.start),
    [0, 81],
  )
})

test('No arrows inferred from a collective, a mixed exchange or an unreported peer', () => {
  const [s] = grouped(
    call('AllReduce', 0, 12, { peer: 3 }),
    call('Send/Receive', 15, 10, { peer: 1 }),
    call('Recv', 26, 3),
  )
  assert.deepEqual(
    s.calls.map((c) => c.kind),
    ['collective', 'exchange', 'receive'],
  )
  assert.deepEqual(s.calls.map(peerDirection), ['', '', ''])
})

test('Bundled Gloo recordings preserve explicit PP microbatches and TP collectives', () => {
  for (const mode of ['pp', 'tp']) {
    const { events } = recording(mode)
    const groups = schedules(events)
    assert.deepEqual(
      groups.map((s) => s.step),
      ['1', '2', '3'],
    )
    for (const s of groups) {
      assert.equal(s.parallel, mode.toUpperCase())
      assert.deepEqual(
        scheduleLanes(s.calls, false).map((r) => r.rank),
        ['0', '1'],
      )
      if (mode === 'pp') {
        assert.deepEqual(s.batches, ['0', '1', '2', '3'])
        assert.equal(scheduleLanes(s.calls, true).length, 8)
        assert.ok(s.calls.some((c) => c.kind === 'send'))
        assert.ok(s.calls.some((c) => c.kind === 'receive'))
      } else {
        assert.deepEqual(s.batches, [])
        assert.equal(s.calls.filter((c) => c.kind === 'collective').length, 4)
      }
    }
  }
})

test('Follow changes at the step progress button target before the first PP or TP call', () => {
  for (const mode of ['pp', 'tp']) {
    const { events, duration } = recording(mode)
    const rank = events.filter((e) => e.rank === '0')
    const steps = trainingSteps(rank)
    assert.equal(steps.length, 3)
    const groups = schedules(rank, [0, duration])
    assert.deepEqual(groups, schedules(rank))
    for (const { marker, number } of steps.slice(1)) {
      const current = scheduleAt(groups, marker.start)
      assert.equal(current.step, number)
      assert.notEqual(scheduleAt(groups, marker.start - 1).step, number)
      assert.ok(current.start > marker.start)
      assert.equal(current.start, current.calls[0].event.start)
      assert.ok(current.calls.every((c) => c.event !== marker))
    }
  }
})

test('Brushing a PP call clips the chart and seek target but keeps the source event intact', () => {
  const rank = recording('pp').events.filter((e) => e.rank === '0')
  const visible = rank.filter((e) => e.start < 600 && e.end > 400)
  const groups = schedules(visible, [400, 600])
  assert.deepEqual(groups, schedules(rank, [400, 600]))
  assert.equal(groups.length, 1)
  const [group] = groups
  assert.deepEqual([group.start, group.end], [400, 600])
  assert.deepEqual(group.batches, ['0'])
  assert.deepEqual(
    group.calls.map((c) => [c.kind, c.start, c.end]),
    [
      ['forward', 400, 600],
      ['send', 518, 587],
    ],
  )
  const { event } = group.calls[0]
  assert.equal(
    event,
    rank.find((e) => e.op === 'Forward'),
  )
  assert.deepEqual([event.start, event.end], [103, 648])
  assert.equal(schedules(rank, [587, 648])[0].calls.length, 1)
  assert.deepEqual(schedules(rank, [648, 648]), [])
})
