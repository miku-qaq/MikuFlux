import * as T from 'three'
import type { Hardware } from './hardware.ts'
import type { Point } from './geometry.ts'

// Nodes encode Linux root buses and PCI functions, not physical switches.
// Their anchors are centroids of the attached sockets, in schematic coordinates.
export function buildFabric(plan: Hardware, sockets: Point[]) {
  const root = new T.Group()
  type Branch = { parent?: string; level: number; ids: number[]; x: number; z: number; position: T.Vector3 }
  const branches = new Map<string, Branch>()
  const leaves: { parent: string; id: number; position: T.Vector3 }[] = []
  for (const e of plan.entries) {
    if (!e.root || !e.path) continue
    const socket = sockets[e.slot]
    let parent: string | undefined
    const chain = [e.root, ...e.path]
    chain.forEach((address, level) => {
      let branch = branches.get(address)
      if (!branch) {
        branch = { level, parent, ids: [], x: 0, z: 0, position: new T.Vector3() }
        branches.set(address, branch)
      }
      branch.ids.push(e.gpu.index)
      branch.x += socket.x
      branch.z += socket.z
      parent = address
    })
    leaves.push({ id: e.gpu.index, parent: chain.at(-1)!, position: new T.Vector3(socket.x, 0.24, socket.z) })
  }
  // The topology layer is static. No moving particles or invented throughput.
  const lineMaterials: { material: T.MeshBasicMaterial; ids: number[] }[] = []
  const rootShape = new T.CylinderGeometry(0.195, 0.195, 0.08, 6)
  const viaShape = new T.OctahedronGeometry(0.107)
  const socketShape = new T.SphereGeometry(0.072, 8, 6)
  const pin = (g: T.BufferGeometry, point: T.Vector3, color: number) => {
    const mesh = new T.Mesh(g, new T.MeshBasicMaterial({ color }))
    mesh.position.copy(point)
    root.add(mesh)
  }
  const wire = (from: T.Vector3, to: T.Vector3, ids: number[]) => {
    const end = to.clone()
    end.y = from.y
    const control = from.clone().lerp(end, 0.55)
    control.y += 0.095
    const curve = new T.CubicBezierCurve3(from, control, end, to)
    const material = new T.MeshBasicMaterial({ transparent: true, depthWrite: false })
    const tube = new T.Mesh(new T.TubeGeometry(curve, 18, 0.026, 5, false), material)
    root.add(tube)
    lineMaterials.push({ material, ids })
  }
  // If two buses have the same centroid, separate the hub glyphs.
  const used: T.Vector3[] = []
  for (const b of branches.values()) {
    const k = 0.59 + 0.28 * (1 - 1 / (1 + b.level))
    const pos = b.position.set((b.x / b.ids.length) * k, 1.52 - 0.052 * b.level, (b.z / b.ids.length) * k)
    // Fan out around the centroid instead of pushing deep bridge chains
    // off the right edge of the board. Visit the nearest ring first.
    const x = pos.x,
      z = pos.z
    let ring = 1,
      step = 0
    while (used.some((other) => other.distanceToSquared(pos) < 0.155)) {
      const angle = (Math.PI * step) / (ring * 3)
      pos.x = x + 0.405 * ring * Math.cos(angle)
      pos.z = z + 0.405 * ring * Math.sin(angle)
      if (++step === ring * 6) {
        ring++
        step = 0
      }
    }
    used.push(pos)
    pin(b.level ? viaShape : rootShape, pos, b.level ? 0xffb257 : 0x61e3cc)
    if (b.parent) wire(branches.get(b.parent)!.position, pos, b.ids)
  }
  for (const leaf of leaves) {
    pin(socketShape, leaf.position, 0x80c6ff)
    wire(branches.get(leaf.parent)!.position, leaf.position, [leaf.id])
  }
  root.visible = false
  let last: number | null | undefined
  function update(show: boolean, selected: number | null) {
    root.visible = show
    if (!show || selected === last) return
    last = selected
    const match = selected != null && leaves.some((l) => l.id === selected)
    for (const { material, ids } of lineMaterials) {
      const active = match && ids.includes(selected)
      material.color.setHex(active ? 0x62f6dd : 0x86beff)
      material.opacity = active ? 1 : match ? 0.29 : 0.86
    }
  }
  return { root, update }
}
