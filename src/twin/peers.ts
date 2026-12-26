import type { Link, Sample } from '../types'

// Only descriptors present in a sample are eligible. The order arranges
// similar path types together; it is neither latency nor throughput.
const kinds = ['PIX', 'PXB', 'PHB', 'NODE', 'SYS', 'SOC'] as const
const names = {
  PIX: ['至多一个 PCIe 桥', 'At most one PCIe bridge'],
  PXB: ['多个 PCIe 桥', 'Multiple PCIe bridges'],
  PHB: ['PCIe 主机桥', 'PCIe host bridge'],
  NODE: ['同一 NUMA 节点内跨主机桥', 'Host bridges in one NUMA node'],
  SYS: ['跨 NUMA 节点', 'Across NUMA nodes'],
  SOC: ['处理器互联', 'Processor interconnect'],
}
export const isNVLink = (kind: string) => /^NV[1-9]\d*$/.test(kind)

export function pathName(kind: string, zh: boolean) {
  if (isNVLink(kind)) return zh ? 'NVLink 可达' : 'NVLink connectivity'
  return names[kind as keyof typeof names]?.[zh ? 0 : 1] ?? kind
}

export interface Peer {
  id: number
  link: Link
}
export function peerRelations(sample: Sample | undefined, selected: number | null) {
  const peers = new Map<number, Peer>()
  if (!sample || sample.demo || selected == null || !sample.links.length) return peers
  const devices = new Set(sample.gpus.filter((g) => g.vendor === 'NVIDIA').map((g) => g.index))
  if (!devices.has(selected)) return peers
  const conflicts = new Set<number>()
  for (const link of sample.links) {
    const id: number | null = link.from === selected ? link.to : link.to === selected ? link.from : null
    if (id == null || id === selected || !devices.has(id) || conflicts.has(id)) continue
    if (!kinds.some((k) => k === link.kind) && !isNVLink(link.kind)) continue
    const old = peers.get(id)
    if (old && old.link.kind !== link.kind) {
      peers.delete(id)
      conflicts.add(id)
    } else if (!old) peers.set(id, { id, link })
  }
  return peers
}

export function groupPeers(peers: Map<number, Peer>) {
  const grouped = new Map<string, Peer[]>()
  for (const peer of peers.values()) {
    const { kind } = peer.link
    const row = grouped.get(kind)
    if (row) row.push(peer)
    else grouped.set(kind, [peer])
  }
  const order = (kind: string) => kinds.findIndex((k) => k === kind)
  return [...grouped]
    .sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b, 'en', { numeric: true }))
    .map(([kind, devices]) => ({ kind, devices: devices.sort((a, b) => a.id - b.id) }))
}
