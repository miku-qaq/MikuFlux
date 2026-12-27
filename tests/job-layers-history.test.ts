import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Observation, Sample } from '../src/types.ts'
import { jobsAt } from '../src/views/jobs.ts'
import { closestReading, makeTrack, readHistory } from '../src/twin/jobHistoryData.ts'

const frame = (ts: number, memory: number | null = 3200, change: Partial<Observation> = {}) =>
  ({
    host: 'test',
    ts,
    remoteTs: ts + 10_000,
    interval: 1,
    gpus: [{ index: 1, uuid: 'one', vendor: 'NVIDIA', util: 91, memUsed: 8300, memTotal: 12000 }],
    processes: [
      {
        gpu: 1,
        pid: 19,
        memory,
        observation: {
          started: 88,
          scope: 'other',
          sm: 0,
          smAt: ts + 9500,
          mem: 75,
          ...change,
        },
      },
    ],
  }) as Sample

test('First observations stay on the 60-second axis and tiny VRAM changes stay small', () => {
  const a = frame(1000),
    b = frame(2000, 3201, { sm: 50 })
  const rows = readHistory([], a, jobsAt(a)[0])
  const single = makeTrack(rows, 'sm')
  assert.deepEqual(single.dots, [{ ts: 1000, x: 100, y: 21 }])
  assert.equal(rows[0].vram, 3200)
  const pair = readHistory([a, b], b, jobsAt(b)[0])
  assert.equal(pair.length, 2)
  assert.ok(pair[0].x > 98 && pair[0].x < 99)
  const mem = makeTrack(pair, 'vram')
  assert.deepEqual([mem.min, mem.max], [3200, 3201])
  assert.ok(Math.abs(mem.dots[0].y - mem.dots[1].y) < 1)
  assert.equal(closestReading(pair, 1600)?.ts, 2000)
  assert.equal(closestReading(pair, 300), undefined)
})

test('Break at a missing task, time gap or per-field dropout. Do not borrow device metrics', () => {
  const end = frame(9000)
  const rows = readHistory(
    [
      frame(1000),
      frame(2000, null, { smAt: 10500 }),
      frame(3000),
      { ...frame(3500), processes: null },
      frame(4000),
      frame(7000, null, { smAt: 11999 }),
      frame(8000, 0, { sm: 15, smAt: 18001 }),
      end,
      frame(10000),
    ],
    end,
    jobsAt(end)[0],
  )
  assert.deepEqual(
    rows.map((p) => p.sm),
    [0, undefined, 0, 0, undefined, undefined, 0],
  )
  assert.deepEqual(
    rows.map((p) => p.vram),
    [3200, undefined, 3200, 3200, undefined, 0, 3200],
  )
  assert.equal(makeTrack(rows, 'sm').path.includes('L'), false)
  assert.equal(makeTrack(rows, 'vram').path.match(/L/g)?.length, 1)
  assert.equal(closestReading(rows, 7000), undefined)
  assert.equal(closestReading(rows, 5500), undefined)
  const missing = frame(5000, null, { sm: undefined })
  const empty = readHistory([], missing, jobsAt(missing)[0])
  assert.equal(makeTrack(empty, 'sm').dots.length, 0)
  assert.equal(makeTrack(empty, 'vram').path, '')
})

test('Cross-host, reincarnated PID, replacement GPU and replay boundaries isolate the focused task', () => {
  const end = frame(65000),
    task = jobsAt(end)[0]
  const recycled = frame(63000, 5600, { started: 99 })
  const swapped = frame(62500)
  swapped.gpus[0].uuid = 'replacement'
  const rows = readHistory(
    [
      frame(4999),
      frame(5000),
      frame(62000),
      swapped,
      recycled,
      { ...frame(64000), host: 'other' },
      { ...frame(64200), demo: true },
      end,
    ],
    end,
    task,
  )
  assert.deepEqual(
    rows.map((r) => r.ts),
    [5000, 62000, 65000],
  )
  assert.deepEqual(
    rows.map((r) => r.join),
    [false, false, false],
  )
  assert.deepEqual(readHistory([end], recycled, task), [])
  assert.deepEqual(readHistory([end], { ...end, demo: true }, task), [])
})
