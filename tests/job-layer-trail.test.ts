import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Observation } from '../src/types.ts'
import { disposeGraph } from '../src/twin/geometry.ts'
import { jobLayers, layerTrail, recordedEvent } from '../src/twin/jobLayers.ts'

const log: Observation = {
  scope: 'owner',
  output: 'file',
  started: 24,
  logAt: 952,
  rank: 0,
  world: 2,
  stepScope: 'matched',
  step: 8,
  layers: 35,
  events: [
    { step: 6, phase: 'forward', activeLayer: 19 },
    { step: 7, phase: 'forward', activeLayer: 0 },
    { step: 7, phase: 'forward', activeLayer: 1 },
    { step: 7, phase: 'forward', activeLayer: 0 },
    { step: 7, route: { peer: 1, expert: 3, tokens: 0 } },
    { step: 7, phase: 'forward', activeLayer: 34 },
    { step: 7, phase: 'backward', activeLayer: 32 },
    { step: 7, phase: 'backward', activeLayer: 5 },
    { step: 7, phase: 'optimizer' },
    { step: 8, phase: 'forward' },
  ],
}

test('Per-step group trail holds exact ordinals through the cursor, without filling gaps or future groups', () => {
  const first = layerTrail(log, 1)!
  assert.equal(first.step, 7)
  assert.equal(first.groups.length, 16)
  assert.deepEqual(
    first.groups.flatMap((g) => g.forward),
    [1],
  )
  assert.deepEqual(
    first.groups.flatMap((g) => g.backward),
    [],
  )
  assert.deepEqual(layerTrail(log, 4)!.groups[0], { forward: [1, 2], backward: [] })
  const all = layerTrail(log, 8)!
  assert.deepEqual(all.groups[15], { forward: [35], backward: [33] })
  assert.deepEqual(
    all.groups.flatMap((g) => g.forward),
    [1, 2, 35],
  )
  assert.deepEqual(
    all.groups.flatMap((g) => g.backward),
    [6, 33],
  )
  assert.equal(layerTrail(log, 9), undefined)
  assert.deepEqual(layerTrail(log, 1), first)
})

test('Missing, unverified or mismatched layer evidence never becomes a group trail', () => {
  for (const i of [undefined, -1, 5.3, 10, NaN, Infinity]) assert.equal(layerTrail(log, i), undefined)
  for (const change of [
    { layers: 0 },
    { layers: undefined },
    { layers: 33 },
    { layers: 65537 },
    { scope: 'other' },
    { stepScope: 'mismatch' },
    { stepScope: undefined },
    { logAt: undefined },
    { output: 'pipe' },
    { events: undefined },
    { events: [{ step: 7, phase: 'optimizer' }] },
  ] as Partial<Observation>[])
    assert.equal(layerTrail({ ...log, ...change }, 0), undefined)
})

test('Current, previous, manual and unreported sheets remain distinct while replay moves in either direction', () => {
  const stack = jobLayers()
  const display = (i: number, selected = -1) => {
    const event = recordedEvent(log, log.events![i])
    stack.configure(35, 0, 1, selected, 0, false, event, layerTrail(log, i))
  }
  const at = (i: number) => stack.plates[i].material.uniforms
  display(7)
  assert.equal(at(0).seen.value, 1)
  assert.equal(at(15).seen.value, 3)
  assert.equal(at(2).recorded.value, 1)
  assert.equal(at(1).seen.value, 0)
  display(8)
  assert.equal(at(2).seen.value, 2)
  assert.ok(stack.plates.every((p) => !p.material.uniforms.recorded.value))
  display(7, 15)
  assert.equal(at(15).chosen.value, 1)
  assert.equal(at(2).recorded.value, 1)
  display(4)
  assert.equal(at(0).seen.value, 1)
  assert.equal(at(15).seen.value, 0)
  assert.equal(at(2).seen.value, 0)
  display(9)
  assert.ok(stack.plates.every((p) => !p.material.uniforms.tracing.value && !p.material.uniforms.seen.value))
  stack.release()
  disposeGraph(stack.group)
})
