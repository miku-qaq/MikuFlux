import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Proc, Sample } from '../src/types.ts'
import { jobsAt, previewStart, priority, recentJob, stepRate } from '../src/views/jobs.ts'
const frame = (ts: number, change: Partial<Proc['observation']> = {}) =>
  ({
    ts,
    host: 'one',
    interval: 1,
    gpus: [{ index: 2, uuid: 'unique', vendor: 'NVIDIA', util: 70 }],
    processes: [
      {
        name: 'python',
        framework: 'pytorch-autograd',
        gpu: 2,
        pid: 26,
        observation: { started: 80, scope: 'owner', smAt: ts, sm: 0, ...change },
      },
    ],
  }) as Sample
test('Job mode requires a PID lifetime, a visible process and an unambiguous device', () => {
  const row = frame(1000),
    proc = row.processes![0]
  const jobs = jobsAt(row)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].gpu.index, 2)
  assert.equal(jobs[0].observation.sm, 0)
  for (const s of [
    { ...row, processes: null },
    { ...row, processes: [proc, proc] },
    { ...row, gpus: [] },
    { ...row, demo: true },
    { ...row, processes: [{ ...proc, observation: undefined }] },
  ])
    assert.equal(jobsAt(s).length, 0)
  assert.equal(priority(jobsAt({ ...row, processes: [{ ...proc, framework: null }] })[0]), 0)
})
test('Prefer own explicit observations over a process marker and ignore relative GPU load', () => {
  const row = frame(1000),
    proc = row.processes![0]
  const other = { ...proc, pid: 2, observation: { started: 44, scope: 'other' as const, sm: 100 } }
  row.processes = [other, proc, { ...proc, pid: 80, observation: { ...proc.observation!, layers: 24 } }]
  assert.deepEqual(
    jobsAt(row).map((j) => j.process.pid),
    [80, 26, 2],
  )
})
test('A recycled PID, replaced GPU, different host, missing task and future sample cannot extend this job', () => {
  const end = frame(70000),
    job = jobsAt(end)[0]
  const other = frame(23000)
  other.gpus[0].uuid = 'replacement'
  const points = recentJob(
    [
      frame(1),
      frame(13000),
      frame(22000, { started: 21 }),
      other,
      { ...frame(24000), host: 'two' },
      { ...frame(25000), processes: null },
      end,
      frame(82000),
    ],
    end,
    job,
  )
  assert.deepEqual(
    points.map((p) => p.ts),
    [13000, 70000],
  )
})
test('Step and pmon samples are deduplicated and a log restart starts a new loss series', () => {
  const first = frame(1000, { loss: 4, step: 5 })
  const next = frame(2000, { smAt: 1000, loss: 4, step: 5 })
  const end = frame(3000, { loss: 3, step: 6 })
  const points = recentJob([first, next, end], end, jobsAt(end)[0])
  assert.deepEqual(
    points.map((p) => p.sm),
    [0, undefined, 0],
  )
  assert.deepEqual(
    points.map((p) => p.loss),
    [4, undefined, 3],
  )
  const restart = frame(4000, { loss: 5, step: 0 })
  assert.deepEqual(
    recentJob([first, next, end], restart, jobsAt(restart)[0]).map((p) => p.loss),
    [undefined, undefined, undefined, 5],
  )
})

test('Startup playback tolerates a flagged short gap without crossing a new process or disconnect', () => {
  assert.equal(previewStart([]), undefined)
  const prev = frame(10_000)
  const last = frame(11_750)
  assert.equal(previewStart([prev, last]), prev.ts)
  assert.equal(previewStart([prev, frame(12_001)]), 12_001)
  assert.equal(previewStart([frame(9500, { started: 22 }), prev, last]), prev.ts)
  assert.equal(previewStart([prev, { ...last, processes: [] }]), last.ts)
  assert.equal(previewStart([frame(9500), { ...prev, processes: [] }, last]), last.ts)
  assert.equal(previewStart(Array.from({ length: 80 }, (_, i) => frame(i * 1000))), 19_000)
})

test('Log rate uses distinct complete steps, ignores polls and stops on reset or stale writes', () => {
  const frames = [0, 1, 2, 3, 4, 5].map((i) =>
    frame(15_000 + i * 2500, {
      logAt: 15_000 + Math.floor(i / 2) * 5000,
      step: Math.floor(i / 2) * 4,
      loss: 4 - i * 0.1,
    }),
  )
  const end = frames.at(-1)!
  const points = recentJob(frames, end, jobsAt(end)[0])
  assert.equal(stepRate(points, end.ts), 48)
  assert.equal(stepRate(points.slice(0, 4), end.ts), undefined)
  assert.equal(stepRate(points, end.ts + 60000), undefined)
  assert.equal(stepRate(points, end.ts - 3000), undefined)
  const restart = frame(30000, { step: 0, logAt: 30000 })
  const reset = recentJob(frames, restart, jobsAt(restart)[0])
  assert.ok(reset.every((p) => p.loss == null))
  assert.equal(stepRate(reset, restart.ts), undefined)
  assert.equal(stepRate([...points, { ts: 30000, step: 11, logAt: 23000 }], 30000), undefined)
})
