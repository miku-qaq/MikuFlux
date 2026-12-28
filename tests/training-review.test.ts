import test from 'node:test'
import assert from 'node:assert/strict'
import { firstNewEntry, recentTraining } from '../src/views/trainingReview.ts'
import { jobsAt } from '../src/views/jobs.ts'
import type { Sample } from '../src/types.ts'
import type { LogEntry } from '../src/views/jobLog.ts'
const entry = (step: number, activeLayer: number): LogEntry => ({ step, activeLayer, phase: 'forward' })
const a = entry(1, 0),
  b = entry(1, 1),
  c = entry(1, 2),
  d = entry(2, 0)
test('Follow only a validated overlap or strictly newer step numbers', () => {
  assert.equal(firstNewEntry([a, b], [b, c, d]), 1)
  assert.equal(firstNewEntry([a, b], [a, b]), undefined)
  assert.equal(firstNewEntry([a, b], [c, d]), 1)
  assert.equal(firstNewEntry([a, b], [d]), 0)
  assert.equal(firstNewEntry([a, b], [c]), undefined)
  assert.equal(firstNewEntry([d], [a, b]), undefined)
  assert.equal(firstNewEntry([a, b, b], [b, b, c]), 2)
  assert.equal(
    firstNewEntry(
      [{ step: 1, route: { expert: 1, peer: 2, tokens: 3 } }],
      [{ step: 1, route: { expert: 1, peer: 2, tokens: 2 } }, a],
    ),
    undefined,
  )
})
const sample = (ts: number, started: number, scope = 'owner', host = 'worker.invalid') =>
  ({
    host,
    ts,
    gpus: [{ index: 0, vendor: 'NVIDIA', uuid: 'A' }],
    processes: [
      {
        pid: 3,
        gpu: 0,
        observation: {
          scope,
          started,
          step: 1,
          output: 'file',
          phase: 'forward',
          logAt: ts,
          layers: 4,
          activeLayer: 1,
          events: [a, b],
        },
      },
    ],
  }) as unknown as Sample
test('Recovery keeps the last replayable frame on the pinned GPU, host and process lifetime', () => {
  const first = sample(1, 1),
    second = sample(2, 2)
  const key = jobsAt(first)[0].key
  const history = [
    first,
    second,
    sample(3, 2, 'other'),
    sample(4, 1, 'owner', 'other.invalid'),
    { ...second, demo: true },
  ]
  assert.equal(recentTraining(history, first.host)?.ts, 2)
  assert.equal(recentTraining(history, first.host, key)?.ts, 1)
  assert.equal(recentTraining(history.slice(1), first.host, key), undefined)
  assert.equal(recentTraining([{ ...first, processes: null }], first.host), undefined)
})

test('Scalar-only progress can reopen the task without attributing any layer', () => {
  const s = sample(11, 2)
  const o = s.processes![0].observation!
  delete o.events
  delete o.activeLayer
  delete o.phase
  o.loss = 0
  assert.equal(recentTraining([s], s.host)?.step, 1)
  o.stepScope = 'mismatch'
  assert.equal(recentTraining([s], s.host), undefined)
})
