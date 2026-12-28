import * as T from 'three'
import { logicalGrid } from './logicalLayout'
import { buildLogical } from './logicalModel'
import { activity, advancePhase } from './activity'
import { board, rack } from './board'
import { bridge, flow } from './flow'
import { disposeGraph, layout, plane } from './geometry'
import { createLabel, type Label } from './labels'
import { buildPackage, gpuPackage, packageVariant } from './package'
import type { Sample, TwinProps } from '../types'
import { hardware } from './hardware'
import { buildFabric } from './fabric'
import { studio } from './palette'
import { isNVLink, peerRelations } from './peers'

export type Pick = { type: 'gpu' | 'link' | 'host'; key: number }
export function topology(p: TwinProps) {
  return p.cluster
    ? JSON.stringify(['cluster', !!p.logicalCluster, p.hosts.map((h) => [h.name, h.sample?.gpus.length])])
    : JSON.stringify([
        p.sample?.host,
        !!p.logical,
        p.logical && p.sample?.gpus.map((g) => g.uuid),
        p.sample?.gpus.map((g) => [g.index, packageVariant(g), g.bus, g.numa, g.numaSource, g.pciPath]),
        hardware(p.sample).order,
        // Only renderable tracks require geometry. Their array indices are
        // retained for picking. PCIe class changes leave the camera alone.
        p.logical
          ? undefined
          : p.sample?.links.flatMap((l, i) => (isNVLink(l.kind) ? [[i, l.kind, l.from, l.to]] : [])),
      ])
}

export function buildModel(parent: HTMLElement, props: () => TwinProps) {
  const { cluster, hosts, sample } = props()
  if (!cluster && sample?.gpus.length && props().logical) return buildLogical(parent, props, sample)
  const root = new T.Group(),
    targets: T.Mesh[] = [],
    labels: Label[] = []
  const grid = layout(cluster ? hosts.length : (sample?.gpus.length ?? 0), cluster)
  const plan = hardware(cluster ? undefined : sample)
  // Keep every array indexed by the original sample. Only the spatial
  // assignment changes, so focus, picking, GPU metrics and links stay aligned.
  const positions = grid.slots.slice()
  plan.order.forEach((input, position) => {
    grid.slots[input] = positions[position]
  })
  let compact = false
  let peers = peerRelations(undefined, null)
  let previousSelection: number | null = null
  let lastSample: Sample | undefined
  const processes = new Map<number, Set<number>>()
  function refreshProcesses(sample?: Sample) {
    if (lastSample === sample) return
    lastSample = sample
    processes.clear()
    if (sample?.demo || !sample?.processes) return
    for (const proc of sample.processes) {
      if (!processes.has(proc.gpu)) processes.set(proc.gpu, new Set())
      processes.get(proc.gpu)!.add(proc.pid)
    }
  }
  const ticks: ((
    p: TwinProps,
    time: number,
    dt: number,
    blend: number,
    hit?: Pick,
    detail?: boolean,
  ) => void)[] = []
  function target(mesh: T.Mesh, type: Pick['type'], key: number) {
    mesh.userData.pick = { type, key }
    targets.push(mesh)
  }
  function attachShadow({ mesh, soft }: ReturnType<typeof board>['contact']) {
    let last: TwinProps['theme'] | undefined
    ticks.push((p) => {
      mesh.visible = p.settings.shadows
      if (last === p.theme) return
      const contact = studio[p.theme].contact
      soft.value = p.theme === 'light'
      mesh.position.y = soft.value && cluster ? -0.36 : -0.63
      mesh.material.color.setHex(contact.tint)
      mesh.material.opacity = contact.opacity
      mesh.scale.setScalar(contact.scale)
      last = p.theme
    })
  }
  if (cluster) {
    hosts.forEach(({ name, sample }, i) => {
      const slot = grid.slots[i],
        unit = rack()
      unit.root.position.set(slot.x, 0, slot.z)
      root.add(unit.root)
      attachShadow(unit.contact)
      target(unit.pick, 'host', i)
      const label = createLabel(parent, () => props().onHost(name), true)
      label.anchor.set(slot.x, 1.1, slot.z)
      labels.push(label)
      const count = sample?.gpus.length ?? 0
      const logical = props().logicalCluster ? logicalGrid(count) : undefined
      const { cols, rows } = logical ?? layout(count)
      let mapped: Sample | undefined
      let order: number[] = []
      const chips = Array.from({ length: count }, (_, j) => {
        const w = 3.25 / cols,
          h = 1.856 / rows
        const pos = logical?.positions[j] ?? j
        const row = Math.floor(pos / cols)
        const span = Math.min(cols, count - row * cols)
        const mesh = plane(Math.min(w * 0.875, 1.34), Math.min(0.78, h * 0.84), 0.986, activity('die', j))
        mesh.position.set(((pos % cols) - (span - 1) * 0.5) * w, 0.986, (row - (rows - 1) * 0.5) * h)
        unit.root.add(mesh)
        return mesh
      })
      const link = flow({ x: 1.64, z: 0.52 }, { x: 1.64, z: 1.26 }, 'net', 0.997, 0.653)
      unit.root.add(link.mesh)
      ticks.push((p, time, dt, _blend, hit) => {
        const h = p.hosts[i]
        const now = h.status === 'online' ? h.sample : undefined
        const over = hit?.type === 'host' && hit.key === i
        label.data(h, over, p.lang === 'zh', p.theme)
        if (mapped !== now) {
          mapped = now
          order = hardware(now).order
        }
        chips.forEach((mesh, j) => {
          const u = mesh.material.uniforms,
            v = now?.gpus[order[j]]?.util
          u.rate.value = v == null ? -1 : v / 100
          u.t.value = time
          advancePhase(mesh.material, dt, u.rate.value)
          u.gain.value = v == null ? studio[p.theme].missingGain : over ? 1.25 : 1
          u.glow.value = Number(p.settings.glow)
        })
        link.mesh.visible = now?.system?.netTx != null || now?.system?.netRx != null
        link.update(now?.system?.netTx, now?.system?.netRx, dt, p.settings.glow)
      })
    })
  } else if (sample && sample.gpus.length) {
    const substrate = board(grid)
    root.add(substrate.base)
    attachShadow(substrate.contact)
    if (plan.roots.size) {
      const paths = buildFabric(plan, substrate.sockets)
      root.add(paths.root)
      ticks.push((p, _time, _dt, _blend, hit) =>
        paths.update(!!p.fabric, hit?.type === 'gpu' ? hit.key : p.selected),
      )
    }
    const network = flow(
      { x: substrate.nic.x, z: substrate.nic.z - 0.88 },
      { x: substrate.nic.x, z: substrate.nic.z - 0.09 },
      'net',
      0.04,
      0.225,
    )
    root.add(network.mesh)
    ticks.push((p, _time, dt) => {
      const sys = p.sample?.system
      network.mesh.visible = !p.fabric && (sys?.netTx != null || sys?.netRx != null)
      network.update(sys?.netTx, sys?.netRx, dt, p.settings.glow)
    })
    const packages = new Map<ReturnType<typeof packageVariant>, ReturnType<typeof buildPackage>>()
    sample.gpus.forEach((gpu, i) => {
      const id = gpu.index,
        variant = packageVariant(gpu)
      if (!packages.has(variant)) packages.set(variant, buildPackage(variant))
      const item = gpuPackage(packages.get(variant)!, id)
      const slot = grid.slots[i]
      item.root.position.set(slot.x, 0, slot.z)
      root.add(item.root)
      target(item.pick, 'gpu', id)
      const label = createLabel(parent, (focus) => props().onSelect(id, focus))
      label.anchor.set(slot.x, 0.6, slot.z)
      labels.push(label)
      const port = substrate.sockets[i]
      // Both tracks terminate on this GPU's own edge connector, even if
      // separate topology data lists a possible peer or fabric switch.
      const side = port.x > slot.x ? 1 : -1
      const turn = port.z === slot.z ? side : -1
      const local = flow(
        { x: slot.x + side * 1.52, z: port.z + turn * 0.76 },
        { x: port.x, z: port.z - turn * 0.358 },
        'pcie',
        0.54,
        0.21,
      )
      root.add(local.mesh)
      ticks.push((p, time, dt, blend, hit, detail) => {
        const g = p.sample!.gpus[i]
        const selected = p.selected === id
        const hovered = !p.focused && hit?.type === 'gpu' && hit.key === id
        const mark = p.phaseMark?.index === id && selected ? p.phaseMark : undefined
        const peer = p.focused ? undefined : peers.get(id)
        label.data(
          g,
          selected || hovered,
          p.lang === 'zh',
          p.theme,
          compact,
          processes.get(id)?.size,
          peer?.link.kind,
          mark?.phase,
          p.fabric ? plan.entries[i] : undefined,
        )
        item.update(
          g,
          selected,
          hovered,
          p.focused,
          !!detail,
          p.settings,
          p.theme,
          time,
          dt,
          blend,
          !!peer,
          mark,
        )
        local.mesh.visible = !p.fabric && (g.tx != null || g.rx != null)
        local.update(g.tx, g.rx, dt, p.settings.glow, p.focused && !selected ? 0.26 : 1)
      })
    })
    sample.links.forEach(({ from, to, kind }, i) => {
      if (!isNVLink(kind) || from === to) return
      const a = grid.slots[sample.gpus.findIndex((g) => g.index === from)]
      const b = grid.slots[sample.gpus.findIndex((g) => g.index === to)]
      if (!a || !b) return
      const path = bridge(a, b)
      root.add(path.mesh)
      target(path.mesh, 'link', i)
      ticks.push((p, _time, dt, _blend, hit) => {
        const link = p.sample!.links[i]
        path.mesh.visible = !p.fabric && (link.forward != null || link.reverse != null)
        const hover = hit?.type === 'link' && hit.key === i
        path.update(link.forward, link.reverse, dt, p.settings.glow, hover ? 1.5 : p.focused ? 0.6 : 1)
      })
    })
  }
  const raycaster = new T.Raycaster()
  function pick(x: number, y: number, camera: T.Camera): Pick | undefined {
    raycaster.setFromCamera(new T.Vector2(x, y), camera)
    return raycaster
      .intersectObjects(targets, false)
      .find(({ object }) => object.userData.pick.type !== 'link' || object.visible)?.object.userData.pick
  }
  function update(time: number, dt: number, blend: number, hit: Pick | undefined, detail: boolean) {
    const p = props()
    if (!p.cluster) {
      if (p.sample !== lastSample || previousSelection !== p.selected) {
        previousSelection = p.selected
        peers = peerRelations(p.sample, p.selected)
      }
      refreshProcesses(p.sample)
    }
    compact =
      labels.length >= 12 ||
      (labels.length >= 7 && parent.clientWidth < (processes.size ? 990 : 780)) ||
      (peers.size > 0 && !p.focused && parent.clientWidth < 550)
    for (const tick of ticks) tick(p, time, dt, blend, hit, detail)
  }
  function dispose() {
    labels.forEach((l) => l.dispose())
    disposeGraph(root)
  }
  return {
    root,
    grid,
    labels,
    pick,
    update,
    dispose,
    get hasPeers() {
      return !!peers.size
    },
  }
}
