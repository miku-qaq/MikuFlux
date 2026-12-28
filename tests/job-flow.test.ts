import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Mesh, PlaneGeometry, ShaderMaterial } from 'three'
import type { Observation } from '../src/types.ts'
import { disposeGraph } from '../src/twin/geometry.ts'
import { jobLayers } from '../src/twin/jobLayers.ts'
import { flowCue, jobFlow } from '../src/twin/jobFlow.ts'

const job: Observation = {
  started: 613,
  scope: 'owner',
  output: 'file',
  logAt: 9012,
  layers: 8,
  step: 4,
  events: [
    { step: 3, phase: 'forward', activeLayer: 0 },
    { step: 4, phase: 'forward', activeLayer: 1 },
    { step: 4, phase: 'forward', activeLayer: 2 },
    { step: 4, phase: 'forward', activeLayer: 5 },
    { step: 4, phase: 'forward', activeLayer: 5 },
    { step: 4, phase: 'forward', activeLayer: 6 },
    { step: 4, phase: 'backward', activeLayer: 6 },
    { step: 4, phase: 'backward', activeLayer: 5 },
    { step: 4, phase: 'backward', activeLayer: 4 },
    { step: 4, phase: 'backward', activeLayer: 5 },
    { step: 4, phase: 'backward' },
    { step: 4, phase: 'backward', activeLayer: 3 },
    { step: 4, phase: 'optimizer' },
  ],
}
function cue(i: number, sample = job) {
  return flowCue(sample, sample.events![i], i)
}
test('Arrows follow consecutive recorded layers of one step, never gaps or jumps', () => {
  assert.deepEqual(cue(1), { stage: 'forward', first: 1, sheet: 1 })
  assert.deepEqual(cue(2), { stage: 'forward', first: 1, sheet: 2 })
  assert.deepEqual(cue(3), { stage: 'forward', first: 5, sheet: 5 })
  assert.deepEqual(cue(4), { stage: 'forward', first: 5, sheet: 5 })
  assert.deepEqual(cue(5), { stage: 'forward', first: 5, sheet: 6 })
  assert.deepEqual(cue(6), { stage: 'backward', first: 6, sheet: 6 })
  assert.deepEqual(cue(8), { stage: 'backward', first: 6, sheet: 4 })
  assert.deepEqual(cue(9), { stage: 'backward', first: 5, sheet: 5 })
  assert.equal(cue(10), undefined)
  assert.deepEqual(cue(11), { stage: 'backward', first: 3, sheet: 3 })
  assert.deepEqual(cue(12), { stage: 'optimizer', first: -1, sheet: -1 })
  // Adjacent groups are insufficient: physical layer IDs must line up.
  assert.deepEqual(cue(3, { ...job, layers: 32 }), { stage: 'forward', first: 2, sheet: 2 })
})
test('Missing structure or an unrelated entry never draws a log path', () => {
  for (const patch of [
    { scope: 'other' },
    { layers: 0 },
    { layers: undefined },
    { layers: 2 },
    { logAt: 0 },
    { stepScope: 'mismatch' },
    { rank: 1, world: 2 },
  ] as Partial<Observation>[]) {
    assert.equal(cue(2, { ...job, ...patch }), undefined)
  }
  assert.equal(flowCue(job, job.events![2], 3), undefined)
  assert.equal(flowCue({ ...job, sm: 98 }), undefined)
  assert.deepEqual(flowCue({ ...job, events: undefined, phase: 'forward', activeLayer: 2 }), {
    stage: 'forward',
    first: 2,
    sheet: 2,
  })
})
test('Flow follows real plate heights, changes direction and clears for invalid marks', () => {
  const stack = jobLayers()
  const flow = jobFlow(stack)
  stack.configure(8)
  const [rim, rail] = flow.group.children as Mesh<PlaneGeometry, ShaderMaterial>[]
  const u = rail.material.uniforms
  for (const i of [2, 8]) {
    const mark = cue(i)!
    flow.configure(mark, 0.51, false, true)
    assert.equal(flow.group.visible, true)
    assert.equal(rail.visible, true)
    const a = stack.plates[mark.first].position.y
    const b = stack.plates[mark.sheet].position.y
    assert.equal(u.direction.value, Math.sign(a - b))
    assert.equal(rail.position.y, (a + b) / 2)
    assert.equal(u.span.value, Math.abs(a - b))
  }
  flow.configure(cue(12), 0, true, false)
  assert.equal(u.direction.value, 0)
  assert.equal(u.glow.value, 0)
  assert.equal(rail.visible, false)
  assert.ok(rim.position.y < stack.plates[7].position.y)
  flow.configure(undefined, 0, false, true)
  assert.equal(flow.group.visible, false)
  disposeGraph(flow.group)
  stack.release()
  disposeGraph(stack.group)
})
