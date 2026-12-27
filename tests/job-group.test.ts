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
