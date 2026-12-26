import assert from 'node:assert/strict'
import { test } from 'node:test'
import { disposeGraph } from '../src/twin/geometry.ts'
import { jobLayers, layerCount, maxSheets, sheetRange } from '../src/twin/jobLayers.ts'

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
