import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTrace } from '../src/views/traceParser.ts'
import { stepIndex, trainingSteps } from '../src/views/traceSteps.ts'

const span = (name: string, ts: number, dur: number, rank = 0, tid = 10) => ({
  ph: 'X',
  name,
  ts,
  dur,
  pid: 1,
  tid,
  cat: 'user_annotation',
  args: { rank },
})
test('Training step progress uses explicit same-thread ranges and skips nested optimizer calls', () => {
  const { events } = parseTrace([
    span('Training Step 1', 0, 100),
    span('Forward', 10, 20),
    span('Backward', 40, 30),
    span('Optimizer Step', 80, 10),
    span('Optimizer.step#AdamW.step', 82, 6),
    span('ProfilerStep#2', 120, 50),
    span('Forward', 121, 24),
    span('Backward', 145, 30),
  ])
  const steps = trainingSteps(events)
  assert.deepEqual(
    steps.map((s) => [s.number, ...s.phases.map((p) => p.name)]),
    [
      ['1', 'Forward', 'Backward', 'Optimizer Step'],
      ['2', 'Forward'],
    ],
  )
  assert.deepEqual(
    [0, 99, 100, 121, 175].map((t) => stepIndex(steps, t)),
    [0, 0, 1, 1, 1],
  )
})
test('Unlabeled operations, different threads or ranks and concurrent steps do not imply one path', () => {
  const { events } = parseTrace([
    span('Training Step 1', 0, 100),
    span('Forward', 0, 40, 1),
    span('Forward', 0, 20, 0, 4),
    span('Autograd::AddmmBackward0', 50, 5),
    span('Backward', 105, 10),
  ])
  assert.deepEqual(trainingSteps(events), [])
  const parallel = parseTrace(
    [0, 1].flatMap((rank) => [span('ProfilerStep#0', 0, 100, rank), span('Forward', 5, 60, rank)]),
  ).events
  assert.deepEqual(trainingSteps(parallel), [])
  assert.equal(trainingSteps(parallel.filter((e) => e.rank === '0')).length, 1)
})
