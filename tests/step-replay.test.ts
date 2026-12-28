import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Observation, Sample } from '../src/types.ts'
import { jobsAt } from '../src/views/jobs.ts'
import { replaySteps } from '../src/views/stepReplay.ts'

function frame(ts: number, step: number, extra: Partial<Observation> = {}): Sample {
  const observation: Observation = {
    started: 45,
    scope: 'owner',
    output: 'file',
    logAt: ts - 1,
    step,
    layers: 4,
    ...extra,
  }
  return {
    ts,
    remoteTs: ts,
    host: 'node',
    gpus: [{ index: 1, vendor: 'NVIDIA', uuid: 'card' }],
    processes: [{ pid: 71, gpu: 1, observation }],
  } as Sample
}

const read = (rows: Sample[], at = rows.at(-1)!) => replaySteps(rows, at, jobsAt(at)[0])

test('Each step selects one replayable batch without joining overlapping file tails or losses', () => {
  const first = frame(1000, 2, {
    events: [
      { step: 1, phase: 'forward', activeLayer: 0 },
      { step: 1, phase: 'forward', activeLayer: 0 },
      { step: 1, phase: 'forward', activeLayer: 1 },
      { step: 1, phase: 'backward' },
      { step: 2, phase: 'forward', activeLayer: 0 },
    ],
  })
  const end = frame(2000, 3, {
    loss: 0,
    series: [
      { step: 1, loss: 4 },
      { step: 2, loss: 2 },
      { step: 3, loss: 0 },
    ],
    events: [
      { step: 1, phase: 'backward', activeLayer: 0 },
      { step: 1, phase: 'optimizer' },
      { step: 2, phase: 'forward', activeLayer: 0 },
      { step: 2, phase: 'backward', activeLayer: 0 },
      { step: 2, phase: 'optimizer' },
    ],
  })
  const rows = [first, end, frame(3000, 4, { loss: 0.5 })]
  const before = structuredClone(rows)
  assert.deepEqual(read(rows, end), [
    { step: 1, ts: 1000, events: 4, forward: 2, backward: 0, optimizer: false },
    { step: 2, ts: 2000, events: 3, forward: 1, backward: 1, optimizer: true, loss: 2 },
    { step: 3, ts: 2000, events: 0, forward: 0, backward: 0, optimizer: false, loss: 0 },
  ])
  assert.deepEqual(rows, before)
})

test('Ignore PID reuse, ambiguous mappings, demo and other devices or hosts, including at the cursor', () => {
  const before = frame(1000, 1, { loss: 8 })
  const other = frame(2000, 2, { loss: 2 })
  const p = other.processes![0]
  const now = frame(3000, 3, { loss: 1 })
  for (const row of [
    frame(2000, 2, { started: 46, loss: 2 }),
    frame(2000, 2, { scope: 'other', loss: 2 }),
    { ...other, host: 'elsewhere' },
    { ...other, demo: true },
    { ...other, processes: null },
    { ...other, processes: [p, p] },
    { ...other, processes: [{ ...p, pid: 72 }] },
    { ...other, gpus: [other.gpus[0], other.gpus[0]] },
    { ...other, gpus: [{ ...other.gpus[0], uuid: 'replacement' }] },
  ]) {
    assert.deepEqual(
      read([before, row], now).map((s) => s.step),
      [1, 3],
    )
    assert.deepEqual(replaySteps([before], row, jobsAt(now)[0]), [])
  }
})

test('A dispatch is replayable but supplies no layers. Reject unmatched ranks and other runs', () => {
  const worker = { rank: 0, world: 2, stepScope: 'matched', runId: 'run' } as const
  const rows = [
    frame(1000, 1, { ...worker, events: [{ step: 1, route: { expert: 8, peer: 1, tokens: 0 } }] }),
    frame(2000, 2, { ...worker, rank: 1, loss: 4 }),
    frame(3000, 3, { ...worker, stepScope: 'mismatch', loss: 3 }),
    frame(4000, 4, { ...worker, stepScope: undefined, loss: 2 }),
    frame(5000, 5, { ...worker, runId: 'another', loss: 1 }),
    frame(6000, 6, { ...worker, loss: 0 }),
  ]
  assert.deepEqual(read(rows), [
    { step: 1, ts: 1000, events: 1, forward: 0, backward: 0, optimizer: false },
    { step: 6, ts: 6000, events: 0, forward: 0, backward: 0, optimizer: false, loss: 0 },
  ])
})

test('Invalid batches cannot invent a replay. Keep independently measured scalar loss', () => {
  const data = frame(4000, 3, {
    loss: 1,
    series: [
      { step: 1, loss: 99 },
      { step: 3, loss: 5 },
    ],
    events: [{ step: 2, phase: 'forward', activeLayer: 4 }],
  })
  assert.deepEqual(
    read([
      frame(1000, 0, { output: 'pipe', loss: 2 }),
      frame(2000, 1, { logAt: 2500, loss: 2 }),
      frame(3000, 2, { loss: Infinity }),
      data,
    ]),
    [{ step: 3, ts: 4000, events: 0, forward: 0, backward: 0, optimizer: false, loss: 1 }],
  )
})

test('Restarts and reversed writes end the search. Repeated polls do not inflate events', () => {
  const end = frame(5000, 1, { logAt: 4200, events: [{ step: 1, phase: 'optimizer' }] })
  for (const prior of [frame(3000, 8, { loss: 1 }), frame(4600, 0, { loss: 2 })]) {
    assert.deepEqual(read([prior, { ...end, ts: 4900 }, end]), [
      { step: 1, ts: 5000, events: 1, forward: 0, backward: 0, optimizer: true },
    ])
  }
})

test('Keep only the latest 64 written step numbers and preserve gaps', () => {
  const rows = Array.from({ length: 110 }, (_, i) => frame(1000 + i, i * 2, { loss: i }))
  const selected = read(rows)
  assert.equal(selected.length, 64)
  assert.deepEqual(
    selected.map((r) => r.step),
    rows.slice(-64).map((s) => s.processes![0].observation!.step),
  )
})

test('Prefer the frame with more distinct observed layers for an equal event count', () => {
  const first = frame(1000, 0, {
    events: [
      { step: 0, phase: 'forward', activeLayer: 0 },
      { step: 0, phase: 'forward', activeLayer: 1 },
    ],
  })
  const last = frame(2000, 0, {
    logAt: 999, // Equal write times are not sufficient to discard a richer batch.
    events: [
      { step: 0, phase: 'forward', activeLayer: 2 },
      { step: 0, phase: 'forward', activeLayer: 2 },
    ],
  })
  assert.deepEqual(read([first, last]), [
    { step: 0, ts: 1000, events: 2, forward: 2, backward: 0, optimizer: false },
  ])
})
