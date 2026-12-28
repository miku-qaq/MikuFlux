import assert from 'node:assert/strict'
import { test } from 'node:test'
import { advanceLog, startStep, stepRanges, type LogCursor } from '../src/views/logPlayback.ts'
import type { LogEntry } from '../src/views/jobLog.ts'

const entries: LogEntry[] = [
  { step: 0, phase: 'backward', activeLayer: 2 },
  { step: 3, phase: 'forward', activeLayer: 0 },
  { step: 3, phase: 'forward', activeLayer: 0 },
  { step: 3, route: { peer: 4, tokens: 72, expert: 1 } },
  { step: 3, phase: 'optimizer' },
  { step: 9, phase: 'forward' },
  { step: 9, phase: 'backward' },
]
const ranges = stepRanges(entries)
const last = entries.length - 1

test('The picker offers only recorded steps and keeps original indices for incomplete and repeated logs', () => {
  assert.deepEqual(stepRanges([]), [])
  assert.deepEqual(ranges, [
    { step: 0, first: 0, last: 0 },
    { step: 3, first: 1, last: 4 },
    { step: 9, first: 5, last: 6 },
  ])
  const single = startStep('a', ranges[0])
  assert.equal(single.playing, false)
  assert.equal(advanceLog(single, last), single)
})

test('Single-step replay preserves all entries across pause and stops before the next step', () => {
  const cursor = startStep('b', ranges[1])
  assert.equal(cursor.i, 1)
  const paused = { ...advanceLog(cursor, last), playing: false }
  assert.equal(paused.i, 2)
  assert.equal(advanceLog(paused, last), paused)
  const resumed = advanceLog({ ...paused, playing: true }, last)
  assert.equal(resumed.i, 3)
  assert.equal(entries[resumed.i].route?.tokens, 72)
  const end = advanceLog(resumed, last)
  assert.deepEqual(end, { batch: 'b', i: 4, playing: false })
  assert.equal(advanceLog(end, last), end)
  assert.equal(advanceLog({ ...end, playing: true }, last).i, 5)
})

test('The last partial step ends on its last observation and full replay still traverses every entry', () => {
  const end = advanceLog(startStep('c', ranges[2]), last)
  assert.deepEqual(end, { batch: 'c', i: last, playing: false })
  let cursor: LogCursor = { batch: 'd', i: 0, playing: true }
  for (let i = 1; i <= last; i++) {
    cursor = advanceLog(cursor, last)
    assert.equal(cursor.i, i)
    assert.equal(cursor.playing, i < last)
  }
})
