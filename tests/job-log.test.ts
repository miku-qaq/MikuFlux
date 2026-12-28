import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Observation } from '../src/types.ts'
import { entryBadge, entryTitle, logBatch, logEntries } from '../src/views/jobLog.ts'
import { recordedEvent } from '../src/twin/jobLayers.ts'

const route = { peer: 1, expert: 24, tokens: 0 }
const log: Observation = {
  scope: 'owner',
  started: 740,
  rank: 0,
  world: 2,
  stepScope: 'matched',
  output: 'file',
  layers: 35,
  experts: 4,
  logAt: 304,
  step: 8,
  loss: 0.6,
  events: [
    { step: 6, phase: 'forward', activeLayer: 0 },
    { step: 6, phase: 'forward', activeLayer: 0 },
    { step: 6, route },
    { step: 6, phase: 'backward', activeLayer: 34 },
    { step: 6, phase: 'optimizer' },
    { step: 7, phase: 'forward' },
  ],
}

test('Log playback retains write order, repeated events and zero counts without fabricating step times', () => {
  const entries = logEntries(log)!
  assert.deepEqual(entries, log.events)
  assert.equal(entries.length, 6)
  assert.equal(entryBadge(entries[2], true), '派发 E24')
  assert.equal(entryTitle(entries[2], log.rank, false), 'Step 6 · Dispatch · R0 → R1 · Expert #24 · 0 tokens')
  assert.deepEqual(recordedEvent(log, entries[0]), { sheet: 0, stage: 'forward', ordinal: 1 })
  assert.equal(recordedEvent(log, entries[2]), undefined)
  assert.deepEqual(recordedEvent(log, entries[3]), { sheet: 15, stage: 'backward', ordinal: 35 })
  assert.deepEqual(recordedEvent(log, entries[4]), { sheet: -1, stage: 'optimizer', ordinal: undefined })
  assert.equal(recordedEvent(log, entries[5])?.ordinal, undefined)
  assert.equal(log.step, 8)
  assert.equal(log.loss, 0.6)
  assert.equal(log.phase, undefined)
})

test('Require owner, regular file and matched global rank before displaying a distributed log batch', () => {
  const invalid: Partial<Observation>[] = [
    { scope: 'other' },
    { scope: 'unknown' },
    { output: 'pipe' },
    { output: undefined },
    { logAt: 0 },
    { logAt: NaN },
    { step: undefined },
    { step: 6 },
    { stepScope: undefined },
    { stepScope: 'mismatch' },
    { rank: undefined },
    { world: undefined },
    { rank: 2 },
    { rank: -1 },
    { rank: 0.5 },
    { world: 1 },
    { world: 65537 },
  ]
  for (const change of invalid) assert.equal(logEntries({ ...log, ...change }), undefined)
  const local: Observation = { ...log, rank: undefined, world: undefined, stepScope: undefined }
  assert.equal(logEntries(local), undefined) // route with no known source
  local.events = [{ step: 8, phase: 'optimizer' }]
  assert.deepEqual(logEntries(local), local.events)
  assert.equal(logEntries({ ...local, runId: 'ignored' }), undefined)
  assert.equal(logEntries({ ...local, events: undefined }), undefined)
})

test('Reject the entire batch when step order, layer, route, or latest explicit record conflicts', () => {
  const valid = { step: 6, phase: 'forward' } as const
  const invalid: Observation['events'][] = [
    [],
    Array(33).fill(valid),
    [{ step: 8 }],
    [{ step: 8, route, phase: 'forward' }],
    [{ step: 7, phase: 'optimizer' }, valid],
    [{ step: 6, route, activeLayer: 0 }],
    [{ step: 6, phase: 'optimizer', activeLayer: 0 }],
    [{ ...valid, activeLayer: 35 }],
    [{ ...valid, activeLayer: -1 }],
    [{ ...valid, activeLayer: 1.1 }],
    [{ step: 8, route: { ...route, expert: 65536 } }],
    [{ step: 8, route: { ...route, peer: 2 } }],
    [{ step: 8, route: { ...route, tokens: -1 } }],
    [{ step: 8, route: { ...route, tokens: 2 ** 31 } }],
  ]
  for (const events of invalid) assert.equal(logEntries({ ...log, events }), undefined)
  assert.equal(logEntries({ ...log, events: Array(32).fill(valid) })?.length, 32)
  assert.equal(logEntries({ ...log, step: 7, phase: 'backward' }), undefined)
  assert.equal(logEntries({ ...log, phase: 'forward' }), undefined)
  assert.equal(logEntries({ ...log, step: 7, phase: 'forward', activeLayer: 1 }), undefined)
  assert.equal(logEntries({ ...log, step: 7, phase: 'forward' })?.length, 6)
  const routed: Observation = { ...log, route, events: [{ step: 8, route }] }
  assert.equal(logEntries(routed)?.length, 1)
  assert.equal(logEntries({ ...routed, route: { ...route, tokens: 1 } }), undefined)
})

test('Cursor follows only the same batch even if native dictionary key order changes', () => {
  const entries = logEntries(log)!
  const key = logBatch('a', log, entries)
  assert.equal(
    key,
    logBatch(
      'a',
      { ...log, sm: 19 },
      entries.map(({ activeLayer, step, route, phase }) => ({ phase, route, activeLayer, step })),
    ),
  )
  assert.notEqual(key, logBatch('b', log, entries))
  assert.notEqual(key, logBatch('a', { ...log, logAt: 307 }, entries))
  assert.notEqual(key, logBatch('a', { ...log, rank: 1 }, entries))
  assert.notEqual(key, logBatch('a', log, [...entries.slice(0, -1), { step: 7, phase: 'backward' }]))
})
