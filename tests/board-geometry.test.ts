import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { boardPorts } from '../src/twin/board.ts'
import { layout, type Point } from '../src/twin/geometry.ts'
import { buildPackage, packageVariant, productMark } from '../src/twin/package.ts'

test('GPU appearance profiles require a model token and preserve unknown device names as generic', () => {
  const card = (name: string) => ({ name, vendor: 'NVIDIA' as const })
  for (const name of ['NVIDIA A100-SXM4-40GB', 'H100 PCIe', 'NVIDIA H200', 'Tesla V100S-PCIE-32GB'])
    assert.equal(packageVariant(card(name)), 'hbm')
  for (const name of ['NVIDIA RTX A6000', 'RTX 6000 Ada Generation', 'A10', 'NVIDIA A40'])
    assert.equal(packageVariant(card(name)), 'workstation')
  assert.equal(packageVariant(card('GeForce RTX 4090')), 'graphics')
  assert.equal(packageVariant(card('GPU-A1000')), 'generic')
  assert.equal(packageVariant(card('A100 GDDR6')), 'generic')
  assert.equal(packageVariant(card('Tesla P40')), 'generic')
  assert.equal(packageVariant({ name: 'Ascend 910B', vendor: 'Ascend' }), 'hbm')
  assert.equal(packageVariant({ name: 'Unknown', vendor: 'Ascend' }), 'generic')
  assert.equal(productMark(card('NVIDIA RTX A6000')), 'RTX A6000')
  assert.equal(productMark(card('NVIDIA A100-SXM4-40GB')), 'A100')
  assert.equal(productMark(card('GeForce RTX 4070 Ti Super')), 'RTX 4070 TI SUPER')
  assert.equal(productMark(card('custom-device 00:00:00.0')), 'GPU')
  assert.equal(productMark({ name: 'Unknown', vendor: 'Ascend' }), 'NPU')
})

test('The open heatsink leaves the activity die and memory banks visible in the card footprint', () => {
  for (const variant of ['hbm', 'graphics', 'workstation', 'generic'] as const) {
    const card = buildPackage(variant)
    const positions = card.surfaces.getAttribute('position')
    assert.ok(positions.count > 0)
    for (let i = 0; i < positions.count; i++) {
      const x = Math.abs(positions.getX(i)),
        z = Math.abs(positions.getZ(i))
      assert.ok(x > card.dw / 2 || z > card.dd / 2)
      assert.ok(x < (variant === 'hbm' ? 1.49 : 1.39))
    }
    for (const part of [card.silicon, card.hardware, card.surfaces, card.components]) {
      part.computeBoundingBox()
      const { min, max } = part.boundingBox!
      assert.ok(min.x >= -1.776 && max.x <= 1.776)
      assert.ok(min.z >= -1.481 && max.z <= 1.481)
      assert.ok(min.y >= 0 && max.y < 0.6)
      part.dispose()
    }
    card.components.geometry.dispose()
    card.components.material.dispose()
  }
})

test('Board ports follow a permutation of the samples without moving CPU, NIC or vents', () => {
  for (let count = 1; count <= 64; count++) {
    const grid = layout(count)
    const { single, cpu, nic, sockets, vents } = boardPorts(grid)
    const order = count === 4 ? [3, 2, 0, 1] : grid.slots.map((_, i) => count - 1 - i)
    assert.deepEqual(boardPorts({ ...grid, slots: order.map((i) => grid.slots[i]) }), {
      single,
      cpu,
      nic,
      vents,
      sockets: order.map((i) => sockets[i]),
    })
    const boxes: [Point, number, number, string][] = [
      [cpu, single ? 0.6 : 0.48, single ? 0.775 : 0.62, 'CPU'],
      [nic, single ? 0.47 : 0.388, single ? 0.336 : 0.277, 'NIC'],
    ]
    for (const v of vents) boxes.push([v, v.width / 2, v.depth / 2, 'vent'])
    for (const socket of sockets) boxes.push([socket, 0.11, 0.6, 'socket'])
    for (const slot of grid.slots) {
      boxes.push([slot, 1.775, 1.48, 'card'])
      for (const a of [-1, 1])
        for (const b of [-1, 1])
          boxes.push([{ x: slot.x + a * 1.214, z: slot.z + b * 1.719 }, 0.408, 0.0845, 'lock'])
    }
    for (let i = 0; i < boxes.length; i++) {
      const [p, hw, hd, name] = boxes[i]
      assert.ok(Math.abs(p.x) + hw < grid.width / 2 && Math.abs(p.z) + hd < grid.depth / 2)
      for (let j = i + 1; j < boxes.length; j++) {
        const [other, w, d, kind] = boxes[j]
        if (Math.abs(p.x - other.x) < hw + w && Math.abs(p.z - other.z) < hd + d)
          assert.fail(count + ' GPUs: ' + name + ' overlaps ' + kind)
      }
    }
  }
})
