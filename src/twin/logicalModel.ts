import * as T from 'three'
import type { Sample, TwinProps, Link } from '../types'
import type { Pick } from './model'
import { buildPackage, gpuPackage, packageVariant } from './package'
import { logicalLayout, bridgeScales } from './logicalLayout'
import { logicalPlan, peerEdges, type LogicalDevice } from './logicalPlan'
import { disposeGraph, type Point } from './geometry'
import { isNVLink } from './peers'
import { flow } from './flow'
import { hub, makePlinth, referencePlane, trunk, peerArc } from './logicArt'
import { makeHud } from './logicHud'

export function buildLogical(parent: HTMLElement, props: () => TwinProps, sample: Sample) {
  const initial = logicalPlan(sample)
  const layout = logicalLayout(initial)
  const { grid, hubs, points, center, roots } = layout
  const root = new T.Group()
  const hud = makeHud(parent, props, initial, layout)
  const backdrop = referencePlane(grid.width, grid.depth)
  root.add(backdrop)
  const plinth = makePlinth()
  const packages = new Map<ReturnType<typeof packageVariant>, ReturnType<typeof buildPackage>>()
  const targets: T.Mesh[] = []
  const docks = new Map<number, Point>()
  const devices = initial.devices.map(({ gpu, slot }) => {
    const point = grid.slots[slot]
    const variant = packageVariant(gpu)
    if (!packages.has(variant)) packages.set(variant, buildPackage(variant))
    const card = gpuPackage(packages.get(variant)!, gpu.index)
    const stand = plinth()
    stand.base.position.set(point.x, 0, point.z)
    card.root.position.y = 0.105
    stand.base.add(card.root)
    root.add(stand.base)
    targets.push(card.pick)
    card.pick.userData.pick = { type: 'gpu', key: gpu.index }
    const side = point.z < center ? 1 : -1
    const dock = { x: point.x, z: point.z + 1.65 * side }
    docks.set(gpu.index, dock)
    const local = flow(dock, { x: point.x, z: point.z + 2.08 * side }, 'pcie', 0.26, 0.11)
    root.add(local.mesh)
    return { card, stand, local }
  })
  const spine = new T.Group()
  root.add(spine)
  const scales = bridgeScales(layout)
  const junctions = initial.nodes.map((node) => {
    const { x, z } = hubs.get(node.id)!
    const mesh = hub(node.kind === 'root')
    mesh.position.set(x, 0, z)
    if (node.kind === 'bridge') {
      const size = scales.get(node.id)!
      mesh.scale.set(size, 1, size)
    } else if (roots.length > 1) mesh.scale.x = Math.min(1, grid.width / roots.length / 3.12)
    spine.add(mesh)
    return { node, mesh }
  })
  if (!roots.length) {
    const host = hub(true)
    host.position.z = center
    spine.add(host)
  }
  const branches = initial.edges.map((edge) => {
    const to = hubs.get(edge.to) ?? docks.get(edge.gpus[0])!
    const line = trunk(hubs.get(edge.from)!, to)
    spine.add(line)
    return { line, ids: edge.gpus, member: false }
  })
  if (!roots.length)
    for (const [id, dock] of docks) {
      const line = trunk({ x: 0, z: center }, dock)
      spine.add(line)
      branches.push({ line, ids: [id], member: true })
    }
  // A selected peer may change with each sample. Keep the plinths, labels
  // and camera in place when a counter appears or a link is withdrawn.
  const peerRoot = new T.Group()
  root.add(peerRoot)
  function peerPath(l: Link) {
    const a = points.get(l.from)!,
      b = points.get(l.to)!
    const { wire, lane } = peerArc(a, b, isNVLink(l.kind))
    peerRoot.add(wire)
    if (lane) peerRoot.add(lane.mesh)
    return { wire, lane }
  }
  let arcs: ReturnType<typeof peerPath>[] = []
  let pairs: Link[] = []
  let pairKey = ''
  let current = initial,
    source = sample,
    selected: number | null | undefined,
    relations: boolean | undefined
  let byId = new Map<number, LogicalDevice>()
  const caster = new T.Raycaster()
  function pick(x: number, y: number, camera: T.Camera): Pick | undefined {
    caster.setFromCamera(new T.Vector2(x, y), camera)
    const gpu = caster.intersectObjects(targets, false)[0]?.object.userData.pick
    if (gpu) return gpu
    if (!peerRoot.visible) return
    const hit = caster
      .intersectObjects(peerRoot.children, false)
      .find((h) => h.object.visible && h.object.userData.link != null)
    if (hit) {
      const link = pairs[hit.object.userData.link]
      const i = source.links.findIndex(
        (l) => l.from === link.from && l.to === link.to && l.kind === link.kind,
      )
      if (i !== -1) return { type: 'link', key: i }
    }
  }
  function update(time: number, dt: number, blend: number, hit: Pick | undefined, detail: boolean) {
    const p = props()
    const row = p.sample!
    const chosen = hit?.type === 'gpu' ? hit.key : p.selected
    const changed = row !== source || selected !== p.selected || relations !== !!p.relations
    if (changed) {
      if (row !== source) current = logicalPlan(row)
      source = row
      selected = p.selected
      relations = !!p.relations
      byId = new Map(current.devices.map((d) => [d.gpu.index, d]))
      pairs = peerEdges(row, relations ? selected : null)
      const key = pairs.map((l) => l.from + '/' + l.to + '/' + l.kind).join('|')
      if (key !== pairKey) {
        disposeGraph(peerRoot)
        root.add(peerRoot)
        arcs = pairs.map((link, i) => {
          const path = peerPath(link)
          path.wire.userData.link = i
          if (path.lane) path.lane.mesh.userData.link = i
          return path
        })
        pairKey = key
      }
    }
    const showPeers = !!relations && !!pairs.length && !p.focused
    spine.visible = !showPeers && !p.focused
    peerRoot.visible = !p.focused
    backdrop.material.uniforms.light.value = Number(p.theme === 'light')
    const dark = p.theme === 'dark'
    const hasPath = chosen != null && (!roots.length || byId.get(chosen)?.root != null)
    for (const { line, ids, member } of branches) {
      const active = hasPath && ids.includes(chosen!)
      line.material.color.setHex(
        active
          ? dark
            ? 0x6af7cd
            : 0x008f80
          : member
            ? dark
              ? 0x70919d
              : 0x668699
            : dark
              ? 0x76b2f5
              : 0x5086c7,
      )
      line.material.opacity = active ? 1 : hasPath ? 0.45 : 0.86
    }
    for (const { node, mesh } of junctions)
      mesh.material.color.setScalar(!hasPath || node.gpus.includes(chosen!) ? 1 : 0.62)
    arcs.forEach(({ wire, lane }, i) => {
      const l = pairs[i]
      const close = chosen == null || chosen === l.from || chosen === l.to
      wire.material.color.setHex(lane ? (dark ? 0xffbd69 : 0xb56517) : dark ? 0x84bfff : 0x2574bb)
      wire.material.opacity = close ? 0.89 : 0.25
      if (lane) {
        lane.mesh.visible = l.forward != null || l.reverse != null
        lane.update(l.forward, l.reverse, dt, p.settings.glow, close ? 1 : 0.48)
      }
    })
    devices.forEach(({ card, stand, local }, i) => {
      const { gpu: g, pids } = current.devices[i]
      const focus = selected === g.index
      const over = hit?.type === 'gpu' && hit.key === g.index
      card.update(g, focus, over, !!p.focused, detail, p.settings, p.theme, time, dt, blend)
      stand.style(p.theme, focus || over, pids?.length ?? 0, p.settings.shadows)
      local.mesh.visible = !showPeers && (g.tx != null || g.rx != null)
      local.update(g.tx, g.rx, dt, p.settings.glow)
    })
    hud.update(current, chosen, showPeers, pairs)
  }
  return {
    root,
    grid,
    labels: hud.labels,
    project: hud.project,
    detach: hud.detach,
    pick,
    update,
    get hasPeers() {
      return !!pairs.length
    },
    dispose() {
      hud.detach()
      disposeGraph(root)
    },
  }
}
