import * as T from 'three'
import { activity } from './activity'
import { board, rack } from './board'
import { bridge, flow } from './flow'
import { disposeGraph, layout, plane } from './geometry'
import { createLabel, type Label } from './labels'
import { buildPackage, gpuPackage, isHBM } from './package'
import type { TwinProps } from '../types'
import { studio } from './palette'

type Pick = { type: 'gpu' | 'link' | 'host'; key: number }
export function topology(p: TwinProps) {
  return p.cluster
    ? JSON.stringify(['cluster', p.hosts.map((h) => [h.name, h.sample?.gpus.length])])
    : JSON.stringify([
        p.sample?.host,
        p.sample?.gpus.map((g) => [g.index, isHBM(g)]),
        p.sample?.links.map((l) => [l.kind, l.from, l.to]),
      ])
}

export function buildModel(parent: HTMLElement, props: () => TwinProps) {
  const { cluster, hosts, sample } = props()
  const root = new T.Group(),
    targets: T.Mesh[] = [],
    labels: Label[] = []
  const grid = layout(cluster ? hosts.length : (sample?.gpus.length ?? 0), cluster)
  let compact = false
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
      const cols = Math.ceil(count / 2)
      const chips = Array.from({ length: count }, (_, j) => {
        const w = 3.25 / cols
        const mesh = plane(Math.min(w * 0.875, 1.34), 0.78, 0.986, activity('die', j))
        mesh.position.set(
          ((j % cols) - (cols - 1) * 0.5) * w,
          0.986,
          count === 1 ? 0 : j < cols ? -0.464 : 0.464,
        )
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
        chips.forEach((mesh, j) => {
          const u = mesh.material.uniforms,
            v = now?.gpus[j]?.util
          u.rate.value = v == null ? -1 : v / 100
          u.t.value = time
          u.gain.value = v == null ? studio[p.theme].missingGain : over ? 1.25 : 1
          u.glow.value = Number(p.settings.glow)
        })
        link.update(now?.system?.netTx, now?.system?.netRx, dt, p.settings.glow)
      })
    })
  } else if (sample && sample.gpus.length) {
    const substrate = board(grid)
    root.add(substrate.base)
    attachShadow(substrate.contact)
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
      network.mesh.visible = sys?.netTx != null || sys?.netRx != null
      network.update(sys?.netTx, sys?.netRx, dt, p.settings.glow)
    })
    const packages = new Map<boolean, ReturnType<typeof buildPackage>>()
    sample.gpus.forEach((gpu, i) => {
      const id = gpu.index,
        hbm = isHBM(gpu)
      if (!packages.has(hbm)) packages.set(hbm, buildPackage(hbm))
      const item = gpuPackage(packages.get(hbm)!, id)
      const slot = grid.slots[i]
      item.root.position.set(slot.x, 0, slot.z)
      root.add(item.root)
      target(item.pick, 'gpu', id)
      const label = createLabel(parent, (focus) => props().onSelect(id, focus))
      label.anchor.set(slot.x, 0.6, slot.z)
      labels.push(label)
      const port = substrate.sockets[i]
      const local = flow(
        { x: slot.x + (port.x > slot.x ? 1 : -1) * 1.617, z: port.z - 0.247 },
        { x: port.x, z: port.z + 0.238 },
        'pcie',
        0.365,
        0.162,
      )
      root.add(local.mesh)
      ticks.push((p, time, dt, blend, hit, detail) => {
        const g = p.sample!.gpus[i]
        const selected = p.selected === id
        const hovered = hit?.type === 'gpu' && hit.key === id
        label.data(g, selected || hovered, p.lang === 'zh', p.theme, compact)
        item.update(g, selected, hovered, p.focused, !!detail, p.settings, p.theme, time, blend)
        local.mesh.visible = g.tx !== null || g.rx !== null
        local.update(g.tx, g.rx, dt, p.settings.glow, p.focused && !selected ? 0.26 : 1)
      })
    })
    sample.links.forEach(({ from, to, kind }, i) => {
      if (!/^NV/i.test(kind) || from === to) return
      const a = grid.slots[sample.gpus.findIndex((g) => g.index === from)]
      const b = grid.slots[sample.gpus.findIndex((g) => g.index === to)]
      if (!a || !b) return
      const path = bridge(a, b)
      root.add(path.mesh)
      target(path.mesh, 'link', i)
      ticks.push((p, _time, dt, _blend, hit) => {
        const link = p.sample!.links[i]
        const hover = hit?.type === 'link' && hit.key === i
        path.update(link.forward, link.reverse, dt, p.settings.glow, hover ? 1.5 : p.focused ? 0.6 : 1)
      })
    })
  }
  const raycaster = new T.Raycaster()
  function pick(x: number, y: number, camera: T.Camera): Pick | undefined {
    raycaster.setFromCamera(new T.Vector2(x, y), camera)
    return raycaster.intersectObjects(targets, false)[0]?.object.userData.pick
  }
  function update(time: number, dt: number, blend: number, hit: Pick | undefined, detail: boolean) {
    const p = props()
    compact = labels.length >= 12 || (labels.length >= 7 && parent.clientWidth < 780)
    for (const tick of ticks) tick(p, time, dt, blend, hit, detail)
  }
  function dispose() {
    labels.forEach((l) => l.dispose())
    disposeGraph(root)
  }
  return { root, grid, labels, pick, update, dispose }
}
