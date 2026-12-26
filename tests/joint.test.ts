import { phaseAt } from '../src/views/traceSteps.ts'
import type { Span } from '../src/views/traceParser.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { traceClock, equalStepClock } from '../src/views/traceClock.ts'
import { importTrace } from '../src/views/traceParser.ts'
import { torchDevice } from '../src/model.ts'
import { connectionHelp } from '../src/connectionHelp.ts'
import type { Sample, Host } from '../src/types.ts'

test('Gap skipping unions overlapping intervals, clips to the zoom range and preserves the real cursor', () => {
  const events = [
    { start: 5, end: 20 },
    { start: 7, end: 12 },
    { start: 12, end: 30 },
    { start: 85, end: 90 },
    { start: 90, end: 112 },
  ]
  const clock = traceClock(events, 10, 100)
  assert.equal(clock.total, 35)
  assert.equal(clock.offset(5), 0)
  assert.equal(clock.offset(40), 20)
  assert.equal(clock.offset(89), 24)
  assert.equal(clock.offset(104), 35)
  assert.deepEqual([0, 12, 19, 20, 24, 35].map(clock.time), [10, 22, 29, 85, 89, 100])
  assert.equal(traceClock([], 100, 500).time(0), 500)
})
test('JSONL and JSONL.GZ preserve complete durations and count incomplete, malformed and unsupported rows', async () => {
  const event = {
    name: 'Forward',
    ph: 'X',
    ts: 1_780_000_000_000_000,
    dur: 50,
    args: { rank: 0, device: 'cpu', step: 1 },
  }
  const source = [
    JSON.stringify(event),
    '',
    'syntax error',
    JSON.stringify({ ...event, ph: 'B' }),
    JSON.stringify({ ...event, ts: event.ts + 12, name: 'MLP', dur: 12 }),
    '{"name":',
  ].join('\r\n')
  for (const file of [new File([source], 'a.jsonl'), new File([gzipSync(source)], 'foo.JSONL.GZ')]) {
    const data = await importTrace(file)
    assert.equal(data.events.length, 2)
    assert.equal(data.skipped, 3)
    assert.equal(data.origin, event.ts)
    assert.equal(data.duration, 50)
    assert.equal(data.events[1].start, 12)
    assert.equal(data.events[1].step, '1')
  }
})
test('First-frame PyTorch selection requires unambiguous measured process evidence', () => {
  const row = {
    gpus: [
      { index: 3, util: 0 },
      { index: 5, util: 100 },
    ],
    processes: [
      { gpu: 3, framework: 'pytorch-autograd' },
      { gpu: 3, framework: 'pytorch' },
    ],
  } as Sample
  assert.equal(torchDevice(row)?.index, 3)
  assert.equal(torchDevice({ ...row, demo: true }), undefined)
  assert.equal(torchDevice({ ...row, processes: null }), undefined)
  assert.equal(torchDevice({ ...row, gpus: [row.gpus[1]] }), undefined)
  assert.equal(
    torchDevice({ ...row, processes: [...row.processes!, { ...row.processes![0], gpu: 5 }] }),
    undefined,
  )
})
test('Authentication messages are translated for SSH and use a generic fallback only for unknown reasons', () => {
  const host: Host = { name: 'fixture.invalid', status: 'error', reason: 'authKeychain', error: 'Fallback' }
  assert.match(connectionHelp(host, 'zh')!, /钥匙串/)
  assert.match(connectionHelp(host, 'en')!, /keychain/)
  assert.equal(connectionHelp({ ...host, reason: 'unrecognized' }, 'en'), 'Fallback')
  assert.equal(connectionHelp({ ...host, reason: 'toString' }, 'zh'), 'Fallback')
})

test('Equal-step playback preserves relative phase progress, real timestamps and gap seeks', () => {
  const slow = { start: 100, end: 10100 },
    fast = { start: 20000, end: 20010 }
  const steps = [{ marker: slow }, { marker: fast }]
  const rows = [slow, { start: 500, end: 2000 }, fast, { start: 20001, end: 20008 }]
  const clock = equalStepClock(rows, steps, 0, 21000)!
  assert.equal(clock.total, 2)
  assert.deepEqual([0, 0.25, 0.5, 1, 1.5, 2].map(clock.time), [100, 2600, 5100, 20000, 20005, 21000])
  assert.deepEqual([0, 2600, 5100, 18000, 20005, 21000].map(clock.offset), [0, 0.25, 0.5, 1, 1.5, 2])
  assert.equal(equalStepClock(rows, steps, 500, 21000), undefined)
  assert.equal(equalStepClock(rows, steps, 0, 20001), undefined)
  assert.equal(equalStepClock(rows, steps.slice(0, 1), 0, 21000), undefined)
  assert.equal(equalStepClock([slow, { start: 15100, end: 15110 }, fast], steps, 0, 21000), undefined)
  assert.equal(equalStepClock(rows, [steps[0], steps[0]], 0, 21000), undefined)
})

test('A GPU phase mark needs a unique physical device and one explicit active host phase', () => {
  const forward = { name: 'Forward', start: 10, end: 30, kernel: false } as Span
  const nested = { ...forward, name: 'Causal Attention' }
  const backward = { ...forward, name: 'Backward' }
  assert.deepEqual(phaseAt([forward, nested], 0, 15), { index: 0, phase: 'Forward', progress: 0.25 })
  assert.deepEqual(phaseAt([backward], 3, 25), { index: 3, phase: 'Backward', progress: 0.75 })
  assert.equal(phaseAt([forward, backward], 0, 15), undefined)
  assert.equal(phaseAt([forward], undefined, 15), undefined)
  assert.equal(phaseAt([forward], 0, 30), undefined)
  assert.equal(phaseAt([{ ...forward, kernel: true }], 1, 12), undefined)
  assert.equal(phaseAt([{ ...forward, name: 'autograd::Backward' }], 1, 12), undefined)
  assert.equal(phaseAt([{ ...forward, name: 'Optimizer.step#AdamW' }], 1, 12)?.phase, 'Optimizer Step')
})
