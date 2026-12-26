import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoSample } from '../src/demo.ts'
import { buildBands, levels, duplex, trainingWindow } from '../src/views/trainingBands.ts'

const start = 1_700_000_000_000
const sample = (n: number) => demoSample('atlas-01', 2, 'idle', start + n * 1000)
test('Training bands preserve recorded zeros and omit missing counters independently', () => {
  const g = sample(0).gpus[0]
  assert.deepEqual(levels(g), [0, 0, 0])
  g.util = 70
  g.memUsed = 30000
  g.memUtil = null
  g.rx = 16000
  g.tx = null
  assert.deepEqual(levels(g), [7, null, null])
  g.tx = 32000
  assert.equal(duplex(g), 48000)
  assert.deepEqual(levels(g), [7, null, 10])
})
test('A dropout or disappeared device leaves an empty interval in each affected lane', () => {
  const rows = [sample(0), sample(1), sample(6), sample(60)]
  rows[1].gpus.shift()
  rows[3].gpus[0].rx = null
  const bands = buildBands(rows, start, start + 60000)
  assert.deepEqual(
    bands.map((b) => b.index),
    [0, 1],
  )
  assert.equal(bands[0].stripes[0][0], 'M0 0h94v7h-94ZM600 0h94v7h-94Z')
  assert.equal(bands[1].stripes[0][0], 'M0 0h94v7h-94ZM100 0h94v7h-94ZM600 0h94v7h-94Z')
  assert.deepEqual(bands[0].tip, [0, 0, null])
  assert.deepEqual(buildBands(rows, start + 2000, start + 5000), [])
})
test('The live time scale follows the newest sample, and history uses the timeline cursor', () => {
  const rows = [sample(0), sample(150)]
  assert.deepEqual(trainingWindow(rows, null), { start: start + 90000, end: start + 150000 })
  assert.deepEqual(trainingWindow(rows, start + 50000), { start: start + 11000, end: start + 71000 })
  assert.deepEqual(trainingWindow(rows, start), { start, end: start + 60000 })
})
