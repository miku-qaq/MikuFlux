import type { GPU, Sample } from '../types'

// Normalize the zero-extended domain used by nvidia-smi, never a partial address.
export function pciAddress(value: unknown): string | undefined {
  if (typeof value === 'string' && /^(?:0000)?[\da-f]{4}:[\da-f]{2}:[01][\da-f]\.[0-7]$/i.test(value))
    return value.slice(-12).toLowerCase()
}

export function validPath(bus: unknown, path: unknown): path is string[] {
  const address = pciAddress(bus)
  if (!address || !Array.isArray(path) || path.length > 16) return false
  const buses = new Set([address.slice(0, 7)])
  for (const part of path) {
    if (!part || pciAddress(part) !== part || part.slice(0, 4) !== address.slice(0, 4)) return false
    const key = part.slice(0, 7)
    if (buses.has(key)) return false
    buses.add(key)
  }
  return true
}

export interface Endpoint {
  gpu: GPU
  slot: number // input index, not a chassis slot or a GPU ID
  bus?: string
  node?: number
  path?: string[]
  root?: string
}

function describe(gpu: GPU, slot: number, counts: Map<string, number>): Endpoint {
  const entry: Endpoint = { gpu, slot }
  const bus = pciAddress(gpu.bus)
  if (gpu.vendor !== 'NVIDIA' || !bus || counts.get(bus) !== 1) return entry
  entry.bus = bus
  if (
    gpu.numa != null &&
    Number.isSafeInteger(gpu.numa) &&
    gpu.numa >= 0 &&
    gpu.numa <= 65535 &&
    (gpu.numaSource === 'topo' || gpu.numaSource === 'sysfs')
  )
    entry.node = gpu.numa
  if (validPath(bus, gpu.pciPath) && gpu.pciPath.every((part) => !counts.has(part))) {
    entry.path = gpu.pciPath
    entry.root = (gpu.pciPath[0] ?? bus).slice(0, 7)
  }
  return entry
}

// Do not join a downstream bus to two different parents, including a
// claimed root bus. Inconsistent paths cannot establish a shared switch.
function rejectConflicts(entries: Endpoint[]) {
  const parents = new Map<string, string>()
  const children = new Map<string, string>()
  const disputed = new Set<string>()
  for (const e of entries) {
    if (!e.path || !e.bus) continue
    let upstream = ''
    for (const part of [...e.path, e.bus]) {
      const bus = part.slice(0, 7)
      if (parents.has(bus) && parents.get(bus) !== upstream) disputed.add(bus)
      // A bridge has a single immediate secondary bus. Reject both
      // branches if an imported path claims two different secondary buses.
      if (upstream) {
        const child = children.get(upstream)
        if (child && child !== bus) {
          disputed.add(child)
          disputed.add(bus)
        }
        children.set(upstream, bus)
      }
      parents.set(bus, upstream)
      upstream = part
    }
  }
  if (disputed.size)
    for (const e of entries) {
      if (e.path && e.bus && [...e.path, e.bus].some((b) => disputed.has(b.slice(0, 7)))) {
        delete e.path
        delete e.root
      }
    }
}

// Only a placement preference for legacy recordings with mixed reachability.
// It never assigns a NUMA ID, PCI ancestor, distance or traffic rate.
function peerOrder(sample: Sample, entries: Endpoint[]) {
  const scores = new Map<number, Map<number, number>>()
  const levels = ['PIX', 'PXB', 'PHB', 'NODE', 'SYS', 'SOC']
  for (const l of sample.links) {
    const nv = /^NV[1-9]\d*$/.test(l.kind)
    if (!nv && !levels.includes(l.kind)) continue
    const score = nv ? 0 : levels.indexOf(l.kind) + 1
    for (const [a, b] of [
      [l.from, l.to],
      [l.to, l.from],
    ]) {
      if (!scores.has(a)) scores.set(a, new Map())
      const row = scores.get(a)!
      row.set(b, row.has(b) && row.get(b) !== score ? 99 : score)
    }
  }
  const remaining = entries.slice(),
    ordered: Endpoint[] = []
  while (remaining.length) {
    const last = ordered.at(-1)
    const weights = last && scores.get(last.gpu.index)
    let best = 0
    if (weights)
      for (let j = 1; j < remaining.length; j++)
        if ((weights.get(remaining[j].gpu.index) ?? 99) < (weights.get(remaining[best].gpu.index) ?? 99))
          best = j
    ordered.push(remaining.splice(best, 1)[0])
  }
  return ordered
}

export function hardwareEndpoints(gpus: GPU[]): Endpoint[] {
  const counts = new Map<string, number>()
  const ids = new Set<string>(),
    repeated = new Set<string>()
  for (const g of gpus) {
    if (g.uuid) {
      if (ids.has(g.uuid)) repeated.add(g.uuid)
      ids.add(g.uuid)
    }
    const bus = pciAddress(g.bus)
    if (bus) counts.set(bus, (counts.get(bus) ?? 0) + 1)
  }
  const entries = gpus.map((g, i) =>
    g.uuid && repeated.has(g.uuid) ? { gpu: g, slot: i } : describe(g, i, counts),
  )
  rejectConflicts(entries)
  return entries
}

export function hardware(sample?: Sample) {
  const entries = hardwareEndpoints(sample?.gpus ?? [])
  const roots = new Set<string>(),
    nodes = new Set<number>(),
    bridges = new Set<string>()
  for (const e of entries) {
    if (e.root) roots.add(e.root)
    if (e.node != null) nodes.add(e.node)
    for (const part of e.path ?? []) bridges.add(part)
  }
  const measured = !sample?.demo && !!(roots.size || nodes.size)
  const key = (e: Endpoint) => (e.root ?? '~') + '/' + [...(e.path ?? []), e.bus ?? '~'].join('/')
  const ordered = measured
    ? entries
        .slice()
        .sort(
          (a, b) =>
            (a.node ?? 65536) - (b.node ?? 65536) ||
            key(a).localeCompare(key(b)) ||
            a.gpu.index - b.gpu.index,
        )
    : sample?.links.length && !sample.demo && entries.length <= 64
      ? peerOrder(sample, entries)
      : entries
  const order = ordered.map((e) => e.slot)
  return { entries, ordered, order, roots, nodes, bridges, measured }
}

export type Hardware = ReturnType<typeof hardware>
