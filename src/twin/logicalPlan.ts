import type { Link, Sample } from '../types.ts'
import { jobsAt, type Job } from '../views/jobs.ts'
import { hardware, type Endpoint } from './hardware.ts'
import { groupPeers, isNVLink, peerRelations } from './peers.ts'

export interface LogicalDevice extends Endpoint {
  jobs: Job[]
  pids: number[] | null
}

export interface LogicalNode {
  id: string // root dddd:bb or the full PCI address of an upstream bridge
  kind: 'root' | 'bridge'
  level: number
  gpus: number[] // descendants, addressed by GPU index in topology order
}

export interface LogicalEdge {
  from: string
  to: string
  gpus: number[]
}

export interface LogicalPlan {
  devices: LogicalDevice[]
  nodes: LogicalNode[]
  edges: LogicalEdge[]
}

// An enabled MIG mode on a physical GPU is valid. An instance ID cannot
// identify a second physical endpoint or be used to connect its peers.
function ambiguousIndices(sample: Sample) {
  const seen = new Set<number>(),
    excluded = new Set<number>()
  for (const { index, uuid } of sample.gpus) {
    if (seen.has(index) || !Number.isSafeInteger(index) || index < 0 || /^MIG-/i.test(uuid ?? ''))
      excluded.add(index)
    seen.add(index)
  }
  return excluded
}

export function logicalPlan(sample: Sample): LogicalPlan {
  const { ordered } = hardware(sample)
  const excluded = ambiguousIndices(sample)
  const byIndex = new Map<number, LogicalDevice>()
  const devices = ordered.map((e): LogicalDevice => {
    const ambiguous = excluded.has(e.gpu.index)
    const endpoint = ambiguous || sample.demo ? { gpu: e.gpu, slot: e.slot } : e
    const device: LogicalDevice = {
      ...endpoint,
      jobs: [],
      pids: ambiguous || !sample.processes ? null : [],
    }
    if (!ambiguous) byIndex.set(e.gpu.index, device)
    return device
  })

  // A PID can use several cards. Count it once per card even if no
  // start time was available. Only unambiguous lifetimes are selectable.
  const counts = new Map<number, Map<number, number>>()
  for (const { gpu, pid } of sample.processes ?? []) {
    if (!byIndex.has(gpu) || !Number.isSafeInteger(pid) || pid <= 0) continue
    if (!counts.has(gpu)) counts.set(gpu, new Map())
    const seen = counts.get(gpu)!
    seen.set(pid, (seen.get(pid) ?? 0) + 1)
  }
  for (const [id, pids] of counts) byIndex.get(id)!.pids = [...pids.keys()].sort((a, b) => a - b)
  for (const job of jobsAt(sample)) {
    const id = job.gpu.index
    if (counts.get(id)?.get(job.process.pid) === 1) byIndex.get(id)!.jobs.push(job)
  }

  const nodes = new Map<string, LogicalNode>()
  // hardware() has already rejected conflicting parentage. A single
  // incoming edge is shared by all leaves under that branch.
  const edges = new Map<string, LogicalEdge>()
  function connect(from: string, to: string, index: number) {
    if (!edges.has(to)) edges.set(to, { from, to, gpus: [] })
    edges.get(to)!.gpus.push(index)
  }
  for (const { gpu, root, path } of devices) {
    if (!root || !path) continue
    const chain = [root, ...path]
    chain.forEach((id, level) => {
      if (!nodes.has(id)) nodes.set(id, { id, kind: level === 0 ? 'root' : 'bridge', level, gpus: [] })
      nodes.get(id)!.gpus.push(gpu.index)
      if (level) connect(chain[level - 1], id, gpu.index)
    })
    connect(chain.at(-1)!, 'gpu:' + gpu.index, gpu.index)
  }
  return { devices, nodes: [...nodes.values()], edges: [...edges.values()] }
}

// Keep PCI reachability separate from the verified PCI tree above. Only
// explicit NVLink endpoints can carry directional traffic in this view.
function displayLink(link: Link): Link {
  const rate = (value: Link['forward']) =>
    value == null || (Number.isFinite(value) && value >= 0 && isNVLink(link.kind)) ? value : null
  const forward = rate(link.forward),
    reverse = rate(link.reverse)
  if (forward === link.forward && reverse === link.reverse) return link
  return { ...link, forward, reverse }
}

export function peerEdges(sample: Sample, selected: number | null): Link[] {
  if (!sample.links.length) return []
  const excluded = ambiguousIndices(sample)
  // peerRelations normally hides DEMO in the measured inspector. Here the
  // explicit simulated graph may also be rendered in a labelled demo scene.
  const source = {
    ...sample,
    demo: false,
    gpus: sample.gpus.filter((g) => !excluded.has(g.index)),
    links: sample.links.filter((l) => !isNVLink(l.kind) || Number(l.kind.slice(2)) <= 64),
  }
  if (selected != null)
    return groupPeers(peerRelations(source, selected)).flatMap((group) =>
      group.devices.map(({ link }) => displayLink(link)),
    )

  // Group both directions together before filtering to NV: a contradictory
  // PCI descriptor must still invalidate an otherwise plausible NV pair.
  const rows = new Map<number, Link[]>()
  for (const link of source.links) {
    const id = Math.min(link.from, link.to)
    if (!rows.has(id)) rows.set(id, [])
    rows.get(id)!.push(link)
  }
  const groups = [...rows.keys()]
    .sort((a, b) => a - b)
    .map((id) =>
      [...peerRelations({ ...source, links: rows.get(id)! }, id).values()]
        .filter((peer) => isNVLink(peer.link.kind))
        .sort((a, b) => a.id - b.id),
    )
  // Bound the dense overview only. Round-robin avoids spending the entire
  // line budget on the first card. Selecting a GPU reveals all its peers.
  const links: Link[] = []
  for (let i = 0; groups.some((g) => g.length > i); i++)
    for (const group of groups) {
      if (group[i]) links.push(displayLink(group[i].link))
      if (links.length === 32) return links
    }
  return links
}
