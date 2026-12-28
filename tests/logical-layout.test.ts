import assert from 'node:assert/strict'
import { test } from 'node:test'
import { demoSample, servers } from '../src/demo.ts'
import { bridgeScales, logicalLayout } from '../src/twin/logicalLayout.ts'
import { logicalPlan } from '../src/twin/logicalPlan.ts'
import type { Point } from '../src/twin/geometry.ts'
import type { Sample } from '../src/types.ts'

const hex = (n: number) => n.toString(16).padStart(2, '0')
const base = demoSample(servers[1], 1, 'idle', 1712345025000)

// Interleave two PCI domains in the sample. Each has a shared upstream
// bridge and a separate downstream port per GPU. IDs are deliberately sparse.
function interleaved(n: number): Sample {
  const gpus = Array.from({ length: n }, (_, i) => {
    const numa = i % 2
    const prefix = '000' + numa + ':'
    const port = Math.floor(i / 2)
    return {
      ...base.gpus[0],
      index: i * 3,
      uuid: 'fixture-' + i,
      bus: prefix + hex(port + 2) + ':00.0',
      numa,
      numaSource: 'sysfs' as const,
      pciPath: [prefix + '00:01.0', prefix + '01:' + hex(port) + '.0'],
    }
  })
  return { ...base, demo: false, gpus }
}

function checkHubs(layout: ReturnType<typeof logicalLayout>) {
  const { grid, hubs, center } = layout
  const laneHalfDepth = Math.min(...grid.slots.map((p) => Math.abs(p.z - center) - 1.75))
  const sizes = bridgeScales(layout)
  const sides: { x: number; scale: number }[][] = [[], []]
  const coords = new Set<string>()
  assert.equal(sizes.size, hubs.size - layout.roots.length)
  for (const [id, point] of hubs) {
    assert.ok(Math.abs(point.x) < grid.width / 2 && Math.abs(point.z) < grid.depth / 2, id)
    assert.ok(Math.abs(point.z - center) < laneHalfDepth, id + ' leaves the central lane')
    const key = point.x.toFixed(7) + '/' + point.z.toFixed(7)
    assert.ok(!coords.has(key), id + ' shares a hub position at ' + key)
    coords.add(key)
    if (point.z === center) continue
    const scale = sizes.get(id)!
    assert.ok(scale > 0 && scale <= 1)
    assert.ok(Math.abs(point.x) + 0.24 * scale < grid.width / 2)
    assert.ok(Math.abs(point.z - center) - 0.24 * scale > 1.11 / 2)
    assert.ok(Math.abs(point.z - center) + 0.24 * scale < laneHalfDepth)
    sides[point.z < center ? 0 : 1].push({ x: point.x, scale })
  }
  for (const side of sides) {
    side.sort((a, b) => a.x - b.x)
    for (let i = 1; i < side.length; i++) {
      const a = side[i - 1],
        b = side[i]
      assert.equal(a.scale, b.scale)
      assert.ok(b.x - a.x > 0.24 * (a.scale + b.scale), 'Bridge bodies overlap in one lane')
    }
  }
}

test('Logical card placements preserve input slots and keep each row centered with clear footprints at 1–64 devices', () => {
  for (let n = 1; n <= 64; n++) {
    const sample = interleaved(n)
    const plan = logicalPlan(sample)
    const layout = logicalLayout(plan)
    const { grid, points, roots, hubs } = layout
    assert.equal(points.size, n)
    assert.equal(grid.slots.length, n)
    assert.equal(roots.length, Math.min(2, n))
    assert.equal(hubs.size, plan.nodes.length)
    assert.equal(hubs.size, n + roots.length * 2)
    checkHubs(layout)
    const rows = new Map<number, Point[]>()
    for (const [i, p] of grid.slots.entries()) {
      assert.deepEqual(p, points.get(sample.gpus[i].index))
      assert.ok(Math.abs(p.x) + 2.11 <= grid.width / 2)
      assert.ok(Math.abs(p.z) + 1.75 <= grid.depth / 2)
      if (!rows.has(p.z)) rows.set(p.z, [])
      rows.get(p.z)!.push(p)
      for (const other of grid.slots.slice(i + 1))
        assert.ok(
          Math.abs(p.x - other.x) >= 4.22 || Math.abs(p.z - other.z) >= 3.5,
          n + ' GPU footprints overlap',
        )
    }
    assert.equal(rows.size, grid.rows)
    for (const row of rows.values()) {
      assert.ok(Math.abs(row.reduce((sum, p) => sum + p.x, 0)) < 1e-7)
      assert.ok(row.length <= grid.cols)
    }
    const z = [...rows.keys()]
    if (grid.rows > 1) assert.ok(Math.abs(Math.min(...z) + Math.max(...z)) < 1e-7)
    const reversed = logicalLayout(logicalPlan({ ...sample, gpus: sample.gpus.slice().reverse() }))
    assert.deepEqual(reversed.points, points)
    assert.deepEqual(reversed.hubs, hubs)
    assert.deepEqual(reversed.grid.slots, grid.slots.slice().reverse())
  }
})

test('A four-card layout keeps both devices on each root opposite each other across the service lane', () => {
  const { grid, points, roots, center, hubs } = logicalLayout(logicalPlan(interleaved(4)))
  assert.equal(grid.cols, 2)
  assert.equal(grid.rows, 2)
  assert.deepEqual(
    roots.map((root) => root.gpus),
    [
      [0, 6],
      [3, 9],
    ],
  )
  for (const root of roots) {
    const [a, b] = root.gpus.map((id) => points.get(id)!)
    assert.equal(a.x, b.x)
    assert.ok(a.z < center && b.z > center)
    assert.equal(hubs.get(root.id)!.z, center)
  }
})

test('Every bridge in a full 16-level chain has a distinct position even with identical descendants', () => {
  const sample = interleaved(1)
  sample.gpus[0].bus = '0000:10:00.0'
  sample.gpus[0].pciPath = Array.from({ length: 16 }, (_, i) => '0000:' + hex(i) + ':01.0')
  const layout = logicalLayout(logicalPlan(sample))
  assert.equal(layout.hubs.size, 17)
  assert.equal(layout.maxLevel, 16)
  checkHubs(layout)
  const points = sample.gpus[0].pciPath.map((id) => layout.hubs.get(id)!)
  for (let i = 1; i < points.length; i++) {
    assert.ok(points[i].x > points[i - 1].x)
    assert.ok(points[i].z > points[i - 1].z)
  }
  assert.ok(Math.abs(points[0].x + points.at(-1)!.x) < 1e-7)
})

test('Nine-card partial rows separate neighboring bridges without shrinking either of them', () => {
  const sample = interleaved(9)
  // Before the two sweeps, branches 3 and 4 were only 0.01235 apart.
  const branch = [1, 2, 3, 3, 4, 5, 6, 7, 7]
  sample.gpus.forEach((g, i) => {
    g.numa = 0
    g.bus = '0000:' + hex(branch[i]) + (branch[i] === branch[i - 1] ? ':01.0' : ':00.0')
    g.pciPath = ['0000:00:' + hex(branch[i]) + '.0']
  })
  const layout = logicalLayout(logicalPlan(sample))
  checkHubs(layout)
  const a = layout.hubs.get('0000:00:03.0')!,
    b = layout.hubs.get('0000:00:04.0')!
  assert.equal(a.z, b.z)
  assert.ok(b.x - a.x >= 0.56)
  assert.equal(layout.hubs.size, 8)
  assert.ok([...bridgeScales(layout).values()].every((scale) => scale === 1))
})

test('A dense 64-card tree compresses both bridge rows and retains all 1024 upstream functions', () => {
  const sample = interleaved(64)
  sample.gpus.forEach((g, i) => {
    const domain = '00' + hex(i) + ':'
    g.bus = domain + '10:00.0'
    g.pciPath = Array.from({ length: 16 }, (_, level) => domain + hex(level) + ':01.0')
  })
  const layout = logicalLayout(logicalPlan(sample))
  checkHubs(layout)
  assert.equal(layout.hubs.size, 64 * 17)
  assert.ok([...bridgeScales(layout).values()].every((scale) => scale < 1))
})
