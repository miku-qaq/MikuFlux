import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoSample, servers } from '../src/demo.ts'
import type { GPU, Sample } from '../src/types.ts'
import { hardware, hardwareEndpoints, pciAddress, validPath } from '../src/twin/hardware.ts'
import { buildFabric } from '../src/twin/fabric.ts'
import { boardPorts } from '../src/twin/board.ts'
import { layout, disposeGraph } from '../src/twin/geometry.ts'

const base = demoSample(servers[1], 4, 'idle', 1712345025000)
function endpoint(i: number, bus: string, path?: string[], node?: number): GPU {
  return {
    ...base.gpus[i],
    index: [7, 0, 2, 13][i],
    bus,
    pciPath: path,
    numa: node,
    numaSource: node == null ? undefined : 'sysfs',
  }
}
const frame: Sample = {
  ...base,
  demo: false,
  links: [],
  gpus: [
    endpoint(0, '00000000:81:00.0', ['0000:80:02.0'], 1),
    endpoint(1, '0000:03:00.0', ['0000:00:01.0', '0000:02:01.0'], 0),
    endpoint(2, '0000:82:00.0', ['0000:80:03.0'], 1),
    endpoint(3, '0000:04:00.0', ['0000:00:01.0', '0000:02:02.0'], 0),
  ],
}

test('PCI ancestry is canonical, bounded and distinguishable from a direct root endpoint', () => {
  assert.equal(pciAddress('00000000:AF:01.5'), '0000:af:01.5')
  assert.equal(pciAddress('0001abcd:af:01.5'), undefined)
  assert.equal(pciAddress('0000:00:20.0'), undefined)
  for (const p of [null, undefined, ['0000:01:00.0', '0000:01:01.1'], ['0001:01:00.0'], ['0000:af:01.2']])
    assert.equal(validPath('0000:af:00.0', p), false)
  const [direct, unknown] = hardwareEndpoints([
    endpoint(0, '0000:00:05.0', [], 0),
    endpoint(1, '0000:00:06.0'),
  ])
  assert.equal(direct.root, '0000:00')
  assert.equal(direct.node, 0)
  assert.equal(unknown.root, undefined)
  assert.equal(unknown.node, undefined)
})

test('mixed-NUMA slot ordering preserves input indices, IDs, and shared bridge ancestry', () => {
  const before = structuredClone(frame)
  const plan = hardware(frame)
  assert.deepEqual(plan.order, [1, 3, 0, 2])
  assert.deepEqual(
    plan.ordered.map((e) => e.gpu.index),
    [0, 13, 7, 2],
  )
  assert.equal(plan.roots.size, 2)
  assert.equal(plan.bridges.size, 5)
  assert.deepEqual(frame, before)
  const grid = layout(4),
    slots = grid.slots.slice()
  plan.order.forEach((i, k) => {
    grid.slots[i] = slots[k]
  })
  const ports = boardPorts(grid)
  const tree = buildFabric(plan, ports.sockets)
  const lines = tree.root.children.filter(
    (m) => m.type === 'Mesh' && 'material' in m && (m.material as { transparent: boolean }).transparent,
  )
  assert.equal(lines.length, 9)
  tree.update(true, 13)
  assert.equal(
    lines.filter((m) => 'material' in m && (m.material as { opacity: number }).opacity === 1).length,
    3,
  )
  tree.update(false, null)
  assert.equal(tree.root.visible, false)
  disposeGraph(tree.root)
})

test('disputed bus, duplicate endpoint and unknown NUMA cannot create a measured bridge', () => {
  const conflict = hardwareEndpoints([
    endpoint(0, '0000:03:00.0', ['0000:00:03.0']),
    endpoint(1, '0000:03:01.0', ['0000:00:04.0']),
  ])
  assert.ok(conflict.every((e) => !e.path))
  const split = hardwareEndpoints([
    endpoint(0, '0000:01:00.0', ['0000:00:01.0']),
    endpoint(1, '0000:02:00.0', ['0000:00:01.0']),
  ])
  assert.ok(split.every((e) => !e.path))
  for (const peer of [
    { ...frame.gpus[1], uuid: frame.gpus[0].uuid },
    { ...frame.gpus[1], bus: frame.gpus[0].bus },
  ]) {
    assert.ok(hardwareEndpoints([frame.gpus[0], peer]).every((e) => !e.path && e.node == null))
  }
  assert.equal(hardwareEndpoints([endpoint(0, '0000:04:01.0', [], -1)])[0].node, undefined)
})

test('mixed legacy connections influence proximity without inventing NUMA or PCI parents', () => {
  const old = {
    ...frame,
    gpus: frame.gpus.map((g) => ({ ...g, numa: undefined, pciPath: undefined })),
    links: [
      { from: 7, to: 0, kind: 'SYS' },
      { from: 7, to: 13, kind: 'PIX' },
      { from: 2, to: 0, kind: 'NODE' },
    ],
  }
  assert.deepEqual(hardware(old).order.slice(0, 2), [0, 3])
  assert.equal(hardware(old).measured, false)
  assert.deepEqual(hardware({ ...old, demo: true }).order, [0, 1, 2, 3])
})
