import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Observation, Proc, Sample } from '../src/types.ts'
import { jobsAt } from '../src/views/jobs.ts'
import { groupAt } from '../src/views/jobGroup.ts'

const runId = '12ab'.repeat(6)
function proc(rank: number, gpu: number, change: Partial<Observation> = {}): Proc {
  return {
    gpu,
    pid: rank + 100,
    name: 'python',
    user: 'worker',
    memory: 2000,
    elapsed: 10,
    command: null,
    observation: {
      scope: 'owner',
      started: 1,
      world: 8,
      rank,
      runId,
      sm: 35,
      smAt: 8000,
      family: 'Qwen',
      ...change,
    },
  }
}
const sample = (host: string, ...processes: Proc[]) =>
  ({
    host,
    ts: 10000,
    remoteTs: 8300,
    interval: 1,
    processes,
    gpus: [1, 2].map((index) => ({ index, vendor: 'NVIDIA', util: 98, uuid: host + index })),
  }) as Sample

function joined(s: Sample, ...peers: Sample[]) {
  const group = groupAt(s, jobsAt(s)[0], peers)
  assert.equal(group?.state, 'joined')
  return group
}

test('Join explicit workers across hosts by run/world and global rank, not device index or PID', () => {
  const local = sample('first', proc(4, 1), proc(1, 2))
  const peer = sample('second', { ...proc(0, 1), pid: 104 }, proc(3, 1))
  const group = joined(local, peer)
  assert.equal(group.hosts, 2)
  assert.equal(group.seen, 4)
  assert.equal(group.world, 8)
  assert.deepEqual(
    group.members.map((m) => [m.rank, m.sample.host, m.job.gpu.index]),
    [
      [0, 'second', 1],
      [1, 'first', 2],
      [3, 'second', 1],
      [4, 'first', 1],
    ],
  )
  assert.equal(group.members[0].sample, peer)
  assert.equal(group.members[0].job.process, peer.processes![0])
  assert.equal(joined(local).seen, 2) // replay stays on the chosen host
})

test('A multi-device worker exposes each lane and counts as one rank, without averaging SM', () => {
  const s = sample('one', proc(0, 2, { sm: 80 }), proc(0, 1, { sm: 0 }))
  const group = joined(s)
  assert.equal(group.seen, 1)
  assert.deepEqual(
    group.members.map((m) => [m.rank, m.sm]),
    [
      [0, 0],
      [0, 80],
    ],
  )
})

test('Ignore stale, demo and unrelated lookalikes even when family, user and GPU names match', () => {
  const local = sample('one', proc(0, 1))
  const group = joined(
    local,
    sample('one', proc(4, 1)),
    { ...sample('past', proc(1, 1)), ts: 8499, interval: 5 },
    { ...sample('future', proc(2, 2)), ts: 11501 },
    { ...sample('demo', proc(3, 1)), demo: true },
    sample('other', proc(4, 1, { scope: 'other' })),
    sample('unknown', proc(5, 1, { scope: 'unknown' })),
    sample('different', proc(6, 1, { runId: 'a'.repeat(24) })),
    sample('anonymous', proc(7, 1, { runId: undefined })),
    { ...sample('same', proc(1, 1)), ts: 9999 },
    { ...sample('same', proc(2, 2)), ts: 11500, remoteTs: 98000 },
  )
  assert.equal(group.hosts, 2)
  assert.deepEqual(
    group.members.map((m) => m.rank),
    [0, 2],
  )
})

test('Only own, well-formed declared global rank and world enter the inspector', () => {
  for (const change of [
    { scope: 'other' },
    { scope: 'unknown' },
    { rank: 8 },
    { rank: -1 },
    { rank: 0.5 },
    { world: 1 },
    { world: 65537 },
    { world: 2.5 },
    { rank: undefined },
    { world: undefined },
  ] satisfies Partial<Observation>[]) {
    const s = sample('one', proc(0, 1, change))
    assert.equal(groupAt(s, jobsAt(s)[0], []), undefined)
  }
  for (const id of [undefined, '123', 'A'.repeat(24), 'g'.repeat(24)]) {
    const s = sample('one', proc(0, 1, { runId: id }))
    assert.equal(groupAt(s, jobsAt(s)[0], [sample('two', proc(1, 1, { runId: id }))])?.state, 'unlinked')
  }
  const local = sample('one', proc(0, 1)),
    stale = jobsAt(local)[0]
  for (const s of [
    { ...local, demo: true },
    sample('one', proc(0, 1, { started: 2 })),
    sample('one', proc(0, 1, { scope: 'other' })),
    sample('one', proc(0, 1, { runId: undefined })),
  ])
    assert.equal(groupAt(s, stale, []), undefined)
})

test('Conflicting declarations, repeated ranks, PID reuse and ambiguous mappings block jumps', () => {
  const local = sample('one', proc(0, 1), proc(1, 2, { tp: 2 }))
  for (const peer of [
    sample('two', proc(0, 2)),
    sample('two', proc(2, 1), proc(2, 1)),
    sample('two', proc(2, 1), proc(2, 2, { started: 2 })),
    sample('two', proc(2, 1), { ...proc(3, 2), pid: 102 }),
    sample('two', proc(2, 1, { world: 4 })),
    sample('two', proc(2, 1, { rank: 9 })),
    sample('two', proc(2, 1, { tp: 4 })),
    sample('two', proc(2, 1, { family: 'Llama' })),
  ]) {
    const group = groupAt(local, jobsAt(local)[0], [peer])
    assert.equal(group?.state, 'conflict')
    assert.equal('members' in group, false)
  }
})

test('SM requires a recent per-process observation on that server, never substitute board load', () => {
  const s = sample(
    'one',
    proc(0, 1, { sm: 0, smAt: 3300 }),
    proc(1, 1, { smAt: 3299 }),
    proc(2, 1, { smAt: 8301 }),
    proc(3, 1, { smAt: undefined }),
    proc(4, 1, { sm: 101 }),
    proc(5, 1, { sm: NaN }),
  )
  const peer = { ...sample('two', proc(6, 2, { smAt: 50000 })), remoteTs: 53200 }
  assert.deepEqual(
    joined(s, peer).members.map((m) => m.sm),
    [0, undefined, undefined, undefined, undefined, undefined, 35],
  )
})

const dispatch = {
  output: 'file' as const,
  step: 0,
  logAt: 6700,
  route: { expert: 5, peer: 3, tokens: 64 },
}

test('A logged MoE dispatch resolves one distinct destination only, without copying destination progress', () => {
  const source = sample('one', proc(0, 1, dispatch))
  const peer = sample('two', proc(3, 2, { step: 222 }))
  const route = joined(source, peer).dispatch!
  assert.equal(route.step, 0)
  assert.equal(route.source, 0)
  assert.equal(route.expert, 5)
  assert.equal(route.peer, 3)
  assert.equal(route.tokens, 64)
  assert.equal(route.target?.sample, peer)
  assert.equal(route.target?.job.gpu.index, 2)
  const sameTail = { ...source, ts: 11000, remoteTs: 9300 }
  assert.equal(joined(sameTail, peer).dispatch?.tokens, 64)
  // The same worker can have an old job object while the sample has advanced.
  const next = sample('one', proc(0, 1, { ...dispatch, step: 1, route: undefined }))
  assert.equal(groupAt(next, jobsAt(source)[0], [peer])?.dispatch, undefined)
})

test('Keep the original dispatch but never guess a jump through a conflict, missing or multi-GPU worker', () => {
  const source = sample('one', proc(0, 1, dispatch))
  const peer = sample('two', proc(3, 1))
  const tagged = jobsAt(source)[0]
  const noTag = sample('one', proc(0, 1, { ...dispatch, runId: undefined }))
  for (const group of [
    groupAt(noTag, jobsAt(noTag)[0], [peer]),
    groupAt(source, tagged, []),
    groupAt(source, tagged, [{ ...peer, ts: 6000 }]),
    groupAt(source, tagged, [peer, sample('three', proc(3, 1))]),
    groupAt(source, tagged, [sample('two', proc(3, 1), proc(3, 2))]),
    groupAt(source, tagged, [sample('two', proc(3, 1, { runId: 'c'.repeat(24) }))]),
  ]) {
    assert.equal(group?.dispatch?.peer, 3)
    assert.equal(group?.dispatch?.target, undefined)
  }
  const same = sample('one', proc(3, 1, { ...dispatch, route: { peer: 3, tokens: 0, expert: 0 } }))
  assert.deepEqual(joined(same).dispatch, { source: 3, peer: 3, expert: 0, tokens: 0, step: 0 })
})

test('Missing, out-of-range and malformed dispatch observations leave no route', () => {
  const { route } = dispatch
  for (const change of [
    { output: 'pipe' },
    { step: undefined },
    { step: -1 },
    { logAt: undefined },
    { logAt: 8301 },
    { route: undefined },
    { route: { ...route, tokens: 2147483648 } },
    { route: { ...route, tokens: -1 } },
    { route: { ...route, expert: 65536 } },
    { route: { ...route, peer: 8 } },
    { route: { ...route, peer: 1.5 } },
  ] satisfies Partial<Observation>[]) {
    const s = sample('one', proc(0, 1, { ...dispatch, ...change }))
    assert.equal(joined(s).dispatch, undefined)
  }
})

const logged = (step: number, extra: Partial<Observation> = {}): Partial<Observation> => ({
  step,
  output: 'file',
  logAt: 7800,
  stepScope: 'matched',
  ...extra,
})

test('Step comparison uses distinct matched ranks across hosts, including step zero and equal steps', () => {
  const a = sample('one', proc(0, 1, logged(0)), proc(0, 2, logged(0)))
  const b = { ...sample('two', proc(1, 1, logged(13, { logAt: 99900 }))), remoteTs: 100000 }
  const { progress } = joined(a, b)
  assert.equal(progress.current, 2)
  assert.equal(progress.workers.get(0)?.devices, 2)
  assert.equal(progress.spread, 13)
  assert.deepEqual(progress.workers.get(0)?.reading, {
    state: 'current',
    step: 0,
    age: 500,
    total: undefined,
    delta: -13,
  })
  assert.deepEqual(progress.workers.get(1)?.reading, {
    state: 'current',
    step: 13,
    age: 100,
    total: undefined,
    delta: 0,
  })
  const tied = joined(a, sample('two', proc(1, 1, logged(0))))
  assert.equal(tied.progress.spread, 0)
  assert.equal(joined(a).progress.spread, undefined)
})

test('File age uses the host clock and cannot freshen on a repeated poll; only matched steps count', () => {
  const s = {
    ...sample(
      'one',
      proc(0, 1, logged(15, { logAt: 40001 })),
      proc(1, 2, logged(84, { logAt: 40000 })),
      proc(2, 1, logged(99, { logAt: 99999, stepScope: undefined })),
      proc(3, 2, logged(105, { logAt: 99999, stepScope: 'mismatch' })),
      proc(4, 1),
    ),
    remoteTs: 100000,
  }
  const { progress } = joined(s)
  assert.equal(progress.current, 1)
  assert.equal(progress.spread, undefined)
  assert.deepEqual(
    [...progress.workers.values()].map(({ reading }) => reading.state),
    ['current', 'stale', 'unverified', 'mismatch', 'missing'],
  )
  assert.deepEqual(progress.workers.get(3)?.reading, { state: 'mismatch' })
  assert.equal(joined({ ...s, ts: 11000, remoteTs: 101000 }).progress.current, 0)
})

test('Disagreement across GPUs of one PID removes just that worker from step comparisons', () => {
  for (const alt of [
    logged(9),
    logged(8, { total: 100 }),
    logged(8, { logAt: 7700 }),
    logged(8, { stepScope: 'mismatch' }),
    {},
  ]) {
    const s = sample(
      'one',
      proc(0, 1, logged(8)),
      proc(0, 2, alt),
      proc(1, 1, logged(19)),
      proc(3, 2, logged(21)),
    )
    const { progress, seen } = joined(s)
    assert.equal(seen, 3)
    assert.equal(progress.current, 2)
    assert.equal(progress.spread, 2)
    assert.deepEqual(progress.workers.get(0), { devices: 2, reading: { state: 'conflict' } })
  }
})

test('Incompatible totals block deltas across ranks but preserve each reported step', () => {
  for (const other of [logged(12, { total: 47 }), logged(22)]) {
    const s = sample('one', proc(0, 1, logged(15, { total: 20 })), proc(1, 2, other))
    const { progress } = joined(s)
    assert.equal(progress.totalConflict, true)
    assert.equal(progress.current, 2)
    assert.equal(progress.spread, undefined)
    assert.deepEqual(progress.workers.get(0)?.reading, { state: 'current', step: 15, total: 20, age: 500 })
  }
})

test('Malformed step values, future writes and non-file sources cannot supply worker progress', () => {
  for (const fields of [
    { step: -1 },
    { step: 1.75 },
    { step: 2 ** 53 },
    { total: 2 },
    { output: 'tty' },
    { output: 'pipe' },
    { logAt: 8301 },
    { logAt: 0 },
    { logAt: undefined },
  ] satisfies Partial<Observation>[]) {
    const { progress } = joined(sample('one', proc(0, 1, logged(4, fields))))
    assert.equal(progress.current, 0)
    assert.equal(progress.workers.get(0)?.reading.state, 'missing')
  }
  const noClock = { ...sample('one', proc(0, 1, logged(11))), remoteTs: undefined }
  assert.equal(joined(noClock).progress.current, 0)
})
