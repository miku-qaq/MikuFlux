import { readFile } from 'node:fs/promises'
import { parseTrace, overlap } from '../src/views/traceParser.ts'
import { trainingSteps } from '../src/views/traceSteps.ts'
import assert from 'node:assert/strict'
const input = JSON.parse(await readFile('build/training/steps.json', 'utf8'))
const trace = parseTrace(input)
const steps = trainingSteps(trace.events)
assert.equal(steps.length, 3)
assert.equal(trace.skipped, 0)
assert.equal(overlap(trace.events).ratio, null)
assert.ok(trace.events.every((e) => !e.kernel && !e.device))
for (const { phases } of steps) {
  assert.deepEqual(
    phases.map((e) => e.op),
    ['Forward', 'Backward', 'Optimizer Step'],
  )
  for (const kind of ['GEMM', 'Attention'])
    assert.ok(trace.events.some((e) => e.op === kind && e.start >= phases[0].start && e.end <= phases[0].end))
}
console.log('PASS CPU training trace, 3 complete steps with attention, matrix products and no GPU kernels')
for (let i = 1; i <= 3; i++) {
  const spans = trace.events.filter((e) => e.step === String(i))
  const parts = new Set(spans.map((e) => e.module).filter(Boolean))
  assert.deepEqual([...parts], ['Embedding', 'Attention', 'FFN', 'Head'])
  assert.equal(spans.find((e) => e.loss != null)?.loss, input.losses[i - 1])
  assert.equal(spans.find((e) => e.name === 'GEMM gradient · Q')?.module, 'Attention')
  assert.equal(spans.find((e) => e.name === 'GEMM gradient · FFN down')?.layer, '0')
}
