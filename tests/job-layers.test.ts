import assert from 'node:assert/strict'
import { test } from 'node:test'
import { disposeGraph } from '../src/twin/geometry.ts'
import {
  jobLayers,
  jobResolution,
  layerCount,
  maxSheets,
  recordedEvent,
  sheetRange,
} from '../src/twin/jobLayers.ts'
import type { Observation } from '../src/types.ts'

test('Layer sheets cover one-based ordinals exactly once, even for uneven groups', () => {
  for (const layers of [1, 2, 9, 16, 17, 32, 35, 83, 256]) {
    let next = 1
    for (let i = 0; i < Math.min(layers, maxSheets); i++) {
      const [start, end = start] = sheetRange(layers, i).split('–').map(Number)
      assert.equal(start, next)
      assert.ok(end >= start)
      next = end + 1
    }
    assert.equal(next, layers + 1)
  }
  for (const invalid of [undefined, -2, 0, 1.5, NaN, Infinity]) assert.equal(layerCount(invalid), undefined)
})

const logged: Observation = {
  started: 2,
  scope: 'owner',
  output: 'file',
  step: 0,
  logAt: 1_000,
  layers: 35,
  activeLayer: 13,
  phase: 'backward',
}

test('Only explicit log evidence can mark a layer, even on an uneven stack', () => {
  for (const layers of [1, 2, 15, 16, 17, 35, 127, 65536]) {
    for (let i = 0; i < Math.min(layers, maxSheets); i++) {
      const [start, end = start] = sheetRange(layers, i).split('–').map(Number)
      for (const ordinal of [start, end])
        assert.deepEqual(recordedEvent({ ...logged, layers, activeLayer: ordinal - 1 }), {
          ordinal,
          stage: 'backward',
          sheet: i,
        })
    }
  }
  for (const scope of ['other', 'unknown'] as const)
    assert.equal(recordedEvent({ ...logged, scope }), undefined)
  assert.equal(recordedEvent({ ...logged, logAt: undefined }), undefined)
  assert.equal(recordedEvent({ ...logged, step: undefined }), undefined)
  assert.equal(recordedEvent({ ...logged, phase: undefined }), undefined)
  assert.equal(recordedEvent({ ...logged, stepScope: 'mismatch' }), undefined)
  assert.deepEqual(recordedEvent({ ...logged, phase: 'optimizer' }), {
    ordinal: undefined,
    stage: 'optimizer',
    sheet: -1,
  })
  assert.equal(recordedEvent({ ...logged, activeLayer: undefined, phase: undefined, sm: 99 }), undefined)
  assert.equal(recordedEvent({ ...logged, layers: undefined })?.sheet, -1)
  for (const activeLayer of [-1, 35, 4.5, NaN, Infinity, undefined])
    assert.deepEqual(recordedEvent({ ...logged, activeLayer }), {
      ordinal: undefined,
      stage: 'backward',
      sheet: -1,
    })
})

test('Log rims and manual selections are independent and clear on a missing observation', () => {
  const layers = jobLayers()
  const event = recordedEvent(logged)!
  const marked = () => layers.plates.filter((p) => p.material.uniforms.recorded.value)
  for (const selected of [-1, 0, event.sheet]) {
    layers.configure(35, 0, 1, selected, 0.2, false, event)
    assert.deepEqual(marked(), [layers.plates[event.sheet]])
    assert.equal(marked()[0].material.uniforms.chosen.value, Number(selected === event.sheet))
  }
  layers.configure(35)
  assert.equal(marked().length, 0)
  assert.ok(layers.plates.every((p) => p.position.x === 0 && p.position.z === 0))
  layers.release()
  disposeGraph(layers.group)
})

test('Quality limits Retina fill and layer effects respect switches independently', () => {
  assert.deepEqual(
    (['low', 'balanced', 'high'] as const).map((q) => jobResolution(500, 300, 3, q)),
    [1, 1.7, 2.35],
  )
  assert.ok(jobResolution(2048, 1200, 2, 'low') < 1)
  const layers = jobLayers()
  layers.configure(32)
  const floor = layers.group.children.find((obj) => obj.renderOrder === -5)!
  const halo = layers.group.children.find((obj) => obj.renderOrder === 21)!
  layers.update(80, false, 0, true, { glow: false, shadows: true })
  assert.equal(floor.visible, true)
  assert.equal(halo.visible, false)
  layers.update(80, false, 0, true, { glow: true, shadows: false })
  assert.equal(floor.visible, false)
  assert.equal(halo.visible, true)
  layers.update(undefined, false, 0)
  assert.equal(halo.visible, false)
  layers.release()
  disposeGraph(layers.group)
})

test('Structural inspection isolates exactly one sheet and never advances process activity', () => {
  const layers = jobLayers()
  const visible = () => layers.plates.filter((p) => p.visible)
  layers.configure()
  assert.equal(visible().length, 1)
  const lid = layers.plates[0].material
  layers.update(70, false, 0.5)
  const phase = lid.uniforms.phase.value
  assert.ok(phase > 0)
  layers.configure(35, 0, 1, 7)
  assert.equal(visible().length, maxSheets)
  assert.deepEqual(
    visible().filter((p) => p.position.x !== 0),
    [layers.plates[7]],
  )
  assert.ok(visible().every((p) => p.material.uniforms.lid.value === 0))
  layers.update(99, false, 1, false)
  assert.equal(lid.uniforms.phase.value, phase)
  layers.configure(35, 0, 0, -1, 0, true)
  assert.equal(visible().length, 0)
  layers.configure(3)
  assert.equal(visible().length, 3)
  assert.equal(layers.plates[0].material, lid)
  layers.update(undefined, true, 1)
  assert.equal(lid.uniforms.rate.value, -1)
  assert.equal(lid.uniforms.phase.value, phase)
  layers.release()
  disposeGraph(layers.group)
  assert.equal(layers.group.children.length, 0)
})
