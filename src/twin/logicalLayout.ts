import type { LogicalPlan } from './logicalPlan.ts'
import type { Point } from './geometry.ts'

// The bridge body is 0.48 wide. Leave a visible gap at normal density and
// compress the whole row uniformly only when the available span runs out.
const bridgePitch = (width: number, count: number) => Math.min(0.64, (width - 0.4) / Math.max(1, count))

function spread(side: Point[], width: number) {
  if (!side.length) return
  side.sort((a, b) => a.x - b.x)
  const step = bridgePitch(width, side.length)
  const limit = (width - 0.4 - step) / 2
  // Reserve enough space for every remaining bridge at either end. Two
  // sweeps give the left and right displacements needed to clear clusters.
  // Their midpoint keeps a shared chain centered on its downstream cards.
  const xs = side.map(({ x }, i) =>
    Math.max(-limit + i * step, Math.min(x, limit - (side.length - i - 1) * step)),
  )
  let left = -limit
  for (let i = 0; i < side.length; i++) {
    side[i].x = Math.max(left, xs[i])
    left = side[i].x + step
  }
  let right = limit
  for (let i = side.length - 1; i >= 0; i--) {
    const x = Math.min(right, xs[i])
    side[i].x = (side[i].x + x) / 2
    right = x - step
  }
}

export function bridgeScales({ grid, hubs, center }: ReturnType<typeof logicalLayout>) {
  const sides: [string[], string[]] = [[], []]
  for (const [id, point] of hubs) {
    if (point.z !== center) sides[point.z < center ? 0 : 1].push(id)
  }
  const scales = new Map<string, number>()
  for (const ids of sides) {
    const scale = Math.min(1, bridgePitch(grid.width, ids.length) / 0.56)
    for (const id of ids) scales.set(id, scale)
  }
  return scales
}

// The cluster thumbnail and the full view share the same slot assignment.
export function logicalGrid(n: number) {
  const cols =
    n <= 2 ? Math.max(1, n) : n <= 6 ? Math.ceil(n / 2) : n <= 8 ? 4 : Math.ceil(Math.sqrt(n * 1.6))
  const rows = Math.max(1, Math.ceil(n / cols))
  const positions: number[] = []
  for (let col = 0; col < cols; col++)
    for (let row = 0; row < rows; row++) {
      const position = row * cols + col
      if (position < n) positions.push(position)
    }
  return { cols, rows, positions }
}

// Place related devices on opposite sides of a shared service lane. The
// logical coordinates never encode physical distances or link latency.
export function logicalLayout(plan: LogicalPlan) {
  const n = plan.devices.length
  const { cols, rows, positions } = logicalGrid(n)
  const pitch = n < 7 ? 6.15 : 5.35
  const front = rows === 1 ? 0 : Math.floor(rows / 2)
  const center = rows === 1 ? -1.87 : ((front - (rows - front)) * 4.9) / 2
  const slots: Point[] = []
  // Fill columns rather than rows to keep adjacent devices on one branch
  // close. Short rows are centered, independent of the original GPU index.
  const points = new Map<number, Point>()
  for (const [i, pos] of positions.entries()) {
    const col = pos % cols,
      row = Math.floor(pos / cols)
    const count = Math.min(cols, n - row * cols)
    const d = plan.devices[i]
    const point = {
      x: (col - (count - 1) / 2) * pitch,
      z: rows === 1 ? 1.37 : center + (row - front + 0.5) * 4.9 + (row < front ? -0.83 : 0.83),
    }
    slots[d.slot] = point
    points.set(d.gpu.index, point)
  }
  const width = cols * pitch - (cols === 1 ? 0 : 0.36)
  const depth = rows === 1 ? 6.8 : rows * 4.9 + 1.54
  const hubs = new Map<string, Point>()
  const sides: [Point[], Point[]] = [[], []]
  const levels: LogicalPlan['nodes'][] = []
  for (const node of plan.nodes) (levels[node.level] ??= []).push(node)
  const roots = levels[0] ?? []
  const maxLevel = Math.max(0, levels.length - 1)
  // Keep all root buses on the centerline. The 1.11-deep root bodies and
  // 0.48-deep bridges need at least 0.795 separation, even on a deep path.
  levels.forEach((band, level) => {
    band.forEach((node, i) => {
      const part = (i + 0.5) / band.length - 0.5
      if (level === 0) {
        hubs.set(node.id, { x: part * width, z: center })
        return
      }
      const avg = (key: 'x' | 'z') =>
        node.gpus.reduce((sum, id) => sum + points.get(id)![key], 0) / node.gpus.length
      const sign = avg('z') < center ? -1 : 1
      const point = {
        x: avg('x') * 0.62 + part * width * 0.28,
        z: center + (0.86 + 0.06 * (level / maxLevel)) * sign,
      }
      hubs.set(node.id, point)
      sides[sign < 0 ? 0 : 1].push(point)
    })
  })
  for (const side of sides) spread(side, width)
  return { grid: { slots, width, depth, cols, rows }, hubs, points, center, roots, maxLevel }
}
