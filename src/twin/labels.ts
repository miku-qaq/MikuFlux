import * as T from 'three'
import type { Endpoint } from './hardware'
import type { GPU, Host, PhaseMark } from '../types'
import { gpuLabel, modelName } from '../deviceNames'
import { summary } from '../model'
import { studio, type Surface } from './palette'
import { pathName } from './peers'

const fmt = (v: number | null) => (v === null ? '—' : Math.round(v) + '%')
const mb = (v?: number | null) =>
  v == null ? '—' : v >= 1000 ? (v / 1000).toFixed(1) + ' GB/s' : Math.round(v) + ' MB/s'

export type Label = ReturnType<typeof createLabel>
export function createLabel(container: HTMLElement, onSelect: (focus: boolean) => void, host = false) {
  const root = document.createElement('div')
  root.className = 'mf-chip-tag'
  root.tabIndex = 0
  root.role = 'button'
  root.style.cssText = `position:absolute;left:0;top:0;display:flex;align-items:center;justify-content:center;gap:8px;
    padding:0 9px;height:25px;border:1px solid transparent;border-radius:6px;visibility:hidden;
    box-sizing:border-box;font:550 11.5px/1 -apple-system,BlinkMacSystemFont,sans-serif;
    font-variant-numeric:tabular-nums;cursor:pointer;white-space:nowrap;user-select:none;`
  const name = document.createElement('span'),
    number = document.createElement('span')
  number.style.cssText = 'font-family:ui-monospace,monospace;min-width:30px;text-align:right'
  const model = document.createElement('small')
  model.className = 'mf-chip-model'
  model.style.cssText =
    'display:inline-block;vertical-align:bottom;max-width:112px;text-overflow:ellipsis;overflow:hidden;margin-left:6px;font-size:10.5px;font-weight:500'
  const dot = document.createElement('span')
  const badge = document.createElement('b')
  badge.style.cssText =
    'font:550 10.5px/14px var(--mono,Menlo,monospace);background:#879fb022;padding:1px 4px;margin-left:5px;border-radius:3px'
  dot.style.cssText = 'height:5px;width:5px;border-radius:50%;flex:none'
  const status = document.createElement('span')
  if (host) {
    root.style.cssText +=
      'display:grid;grid-template-columns:6px 1fr auto;height:62px;column-gap:7px;row-gap:3px;padding:7px 10px'
    status.style.cssText = 'grid-column:1/-1;font-size:10px;line-height:14px;white-space:pre'
    name.style.cssText = 'overflow:hidden;text-overflow:ellipsis;max-width:120px'
  }
  const line = document.createElement('div')
  line.style.cssText =
    'position:absolute;left:0;top:0;height:1px;transform-origin:left center;visibility:hidden;pointer-events:none'
  const marker = document.createElement('div')
  marker.style.cssText =
    'position:absolute;left:0;top:0;width:5px;height:5px;visibility:hidden;border-radius:50%;pointer-events:none'
  if (host) root.append(dot, name, number, status)
  else {
    status.style.cssText =
      'display:none;grid-area:2/1/3/4;font-size:10.5px;line-height:13px;text-align:center'
    number.style.gridArea = '1/3'
    root.append(dot, name, status, number)
  }
  container.append(line, marker, root)
  root.onclick = () => onSelect(false)
  root.ondblclick = () => onSelect(true)
  root.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onSelect(e.shiftKey)
    }
  }
  let selected = false,
    last = '',
    width = 100,
    height = 25
  function data(
    item: GPU | Host,
    active: boolean,
    zh: boolean,
    theme: Surface,
    compact = false,
    processes = 0,
    peer?: string,
    phase?: PhaseMark['phase'],
    endpoint?: Endpoint,
    description?: string,
    dense = false,
  ) {
    const palette = studio[theme].label
    selected = active
    let label: string,
      metric: string,
      color: string,
      note = '',
      product = ''
    if ('status' in item) {
      const online = item.status === 'online' && !!item.sample
      const gpus = online ? item.sample!.gpus : []
      const { util, mem, idle } = summary(online ? item.sample : undefined)
      const sys = online ? item.sample?.system : undefined
      label = item.name
      root.title = [item.name, modelName(sys?.cpuModel), ...new Set(gpus.map((g) => modelName(g.name)))]
        .filter(Boolean)
        .join(' · ')
      color = online ? palette.live : item.status === 'error' ? palette.fault : palette.offline
      metric = online
        ? fmt(util)
        : zh
          ? { offline: '未连接', stale: '数据过期', connecting: '连接中', online: '在线', error: '断连' }[
              item.status
            ]
          : item.status
      note = online
        ? gpus.length +
          ' GPU  ·  ' +
          (idle ?? '—') +
          (zh ? ' 空闲' : ' idle') +
          '  ·  ' +
          (zh ? '显存 ' : 'VRAM ') +
          fmt(mem) +
          '\n' +
          (zh ? '网络  ' : 'Net  ') +
          '↓' +
          mb(sys?.netRx) +
          ' ↑' +
          mb(sys?.netTx)
        : zh
          ? '暂无实时数据'
          : 'No live data'
    } else {
      label = (compact ? '#' : item.vendor === 'Ascend' ? 'NPU ' : 'GPU ') + item.index
      if (root.dataset.gpu !== String(item.index)) root.dataset.gpu = String(item.index)
      if (description == null && root.title !== modelName(item.name)) root.title = modelName(item.name)
      if (!compact || active) product = gpuLabel(item.name)
      metric = fmt(item.util)
      if (processes > 0) {
        note = zh ? '进程 ' + processes : processes + (processes === 1 ? ' proc' : ' procs')
        if (!compact && item.memUsed != null && item.memTotal) {
          note += (zh ? '  ·  显存 ' : '  ·  VRAM ') + fmt((100 * item.memUsed) / item.memTotal)
        }
      }
      if (phase)
        note = zh
          ? phase === 'Forward'
            ? '前向传播'
            : phase === 'Backward'
              ? '反向传播'
              : '优化器更新'
          : phase
      if (endpoint)
        note =
          [endpoint.node != null ? 'N' + endpoint.node : '', endpoint.bus?.replace(/^0000:/, '')]
            .filter(Boolean)
            .join('  ·  ') || (zh ? '路径未知' : 'Unknown path')
      const pressure = item.memUsed !== null && item.memTotal && item.memUsed / item.memTotal > 0.94
      color =
        item.util === null
          ? palette.unknown
          : pressure || (item.temp ?? 0) >= 85
            ? palette.warning
            : item.util < 5
              ? palette.idle
              : palette.busy
    }
    if (description != null) note = description
    const key = [theme, label, metric, color, active, note, peer, zh, compact, product, dense].join('/')
    if (key === last) return
    last = key
    if (!host) {
      root.style.display = note ? 'grid' : 'flex'
      root.style.gridTemplateColumns = compact ? 'auto 0 auto' : '5px 1fr auto'
      root.style.height = note ? '42px' : '25px'
      root.style.padding = note ? (compact ? '5px 6px' : '5px 9px') : compact ? '0 6px' : '0 9px'
      root.style.gap = compact ? '3px' : '3px 8px'
      dot.style.display = compact ? 'none' : 'block'
      status.style.display = note ? 'block' : 'none'
    }
    name.textContent = label
    status.textContent = note
    if (product) {
      model.textContent = product
      model.style.color = palette.secondary
      model.style.marginLeft = dense ? '0' : '6px'
      if (dense) status.prepend(model, ' · ')
      else name.append(model)
    }
    if (peer && !compact) {
      badge.textContent = peer
      badge.style.color = palette.secondary
      badge.title = (zh ? '与选中卡的逻辑拓扑 · ' : 'Topology to selected GPU · ') + pathName(peer, zh)
      name.append(badge)
    }
    number.textContent = metric
    dot.style.background = number.style.color = color
    const state = active ? palette.active : palette.normal
    line.style.backgroundColor = state.leader
    line.style.boxShadow = palette.leaderShadow
    marker.style.backgroundColor = state.pin
    marker.style.boxShadow = palette.pinShadow
    root.style.borderColor = state.edge
    root.style.backgroundColor = state.fill
    root.style.color = palette.text
    root.style.boxShadow = palette.shadow
    status.style.color =
      phase === 'Forward'
        ? 'var(--teal)'
        : phase === 'Backward'
          ? 'var(--blue)'
          : phase
            ? 'var(--purple)'
            : palette.secondary
    width = root.offsetWidth || width
    height = root.offsetHeight || height
  }
  function place(x: number, y: number, toX: number, toY: number) {
    root.style.visibility = line.style.visibility = marker.style.visibility = 'visible'
    root.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)'
    const startX = Math.max(x + 19, Math.min(x + width - 19, toX)),
      startY = Math.max(y, Math.min(y + height, toY))
    const dx = toX - startX,
      dy = toY - startY
    line.style.width = Math.hypot(dx, dy) + 'px'
    line.style.transform =
      'translate3d(' + startX + 'px,' + startY + 'px,0) rotate(' + Math.atan2(dy, dx) + 'rad)'
    marker.style.transform = 'translate3d(' + (toX - 2.5) + 'px,' + (toY - 2.5) + 'px,0)'
  }
  function hide() {
    root.style.visibility = line.style.visibility = marker.style.visibility = 'hidden'
  }
  let opacity = 1
  function fade(amount: number) {
    if (amount === opacity) return
    opacity = amount
    root.style.opacity = line.style.opacity = marker.style.opacity = String(amount)
    root.inert = amount < 0.5
  }
  function dispose() {
    root.remove()
    line.remove()
    marker.remove()
  }
  return {
    get selected() {
      return selected
    },
    get width() {
      return width
    },
    get height() {
      return height
    },
    element: root,
    anchor: new T.Vector3(),
    data,
    place,
    hide,
    fade,
    dispose,
  }
}

type Box = { x: number; y: number; w: number; h: number }
const hit = (a: Box, b: Box, gap: number) =>
  a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y

export function projectLabels(
  labels: Label[],
  camera: T.Camera,
  width: number,
  height: number,
  focused: boolean,
  cluster: boolean,
  hasPeers = false,
  hasHardware = false,
) {
  const project = (p: T.Vector3) => {
    const v = p.clone().project(camera)
    return { x: (1 + v.x) * width * 0.5, y: (1 - v.y) * height * 0.5, z: v.z }
  }
  const occupied: Box[] = [
    { x: width - 61, y: height - 120, w: 61, h: 78 },
    { x: 14, y: 54, w: hasHardware ? 220 : 118, h: hasHardware ? 40 : 23 },
  ]
  if (hasPeers) occupied.push({ x: 18, y: height - 86, w: Math.min(330, width - 88), h: 36 })
  const points = labels
    .map((tag) => {
      const { x, y, z } = project(tag.anchor)
      const xEnd = project(tag.anchor.clone().add(new T.Vector3(1, 0, 0)))
      const zEnd = project(tag.anchor.clone().add(new T.Vector3(0, 0, 1)))
      const dx = Math.hypot(xEnd.x - x, zEnd.x - x) * 1.46,
        dy = Math.hypot(xEnd.y - y, zEnd.y - y) * 1.08
      const sx = Math.sign(tag.anchor.x)
      const sz = Math.sign(tag.anchor.z)
      const small = labels.length < 5
      const vx = small ? sx * 1.53 : 0
      const vz = sz === 0 ? -1.32 : sz * 1.42
      const target = project(tag.anchor.clone().add(new T.Vector3(vx, -0.18, vz)))
      // At oblique angles a chip behind the selected one can project
      // underneath its badge. Reserve the visible package, not just the die.
      const hull = []
      if (!cluster && !focused && labels.length <= 8)
        for (const i of [-1, 1])
          for (const j of [-1, 1])
            for (const h of [0.03, 0.55])
              hull.push(project(new T.Vector3(tag.anchor.x + 1.775 * i, h, tag.anchor.z + 1.48 * j)))
      const xs = hull.map((p) => p.x),
        ys = hull.map((p) => p.y)
      const bounds =
        hull.length && hull.every((p) => p.z >= -1 && p.z <= 1)
          ? {
              x: Math.min(...xs),
              y: Math.min(...ys),
              w: Math.max(...xs) - Math.min(...xs),
              h: Math.max(...ys) - Math.min(...ys),
            }
          : undefined
      return { tag, x, y, z, dx, dy, target, bounds }
    })
    .sort((a, b) => Number(b.tag.selected) - Number(a.tag.selected) || a.z - b.z)
  for (const { x, y, dx, dy } of points) {
    occupied.push({ x: x - 0.84 * dx, y: y - dy, w: 1.68 * dx, h: dy * 2 })
  }
  const faces = points.flatMap((p) => (p.bounds ? [p.bounds] : []))
  for (const { tag, x, y, z, dx, dy, target, bounds } of points) {
    if (z >= 1 || z <= -1 || x < 0 || x > width || y < 0 || y > height || (focused && !tag.selected)) {
      tag.hide()
      continue
    }
    const w = tag.width,
      h = tag.height
    const topLimit = cluster || h === 25 ? 54 : 64
    const side = x < width / 2 ? -1 : 1,
      vertical = y < height / 2 ? -1 : 1
    if (bounds) {
      // Anchor labels along the nearest clear edge when there is room.
      // If an interior device has no free edge, keep the compact fallback.
      const options: { box: Box; tx: number; ty: number; cost: number }[] = []
      const add = (px: number, py: number, tx: number, ty: number) => {
        const box = {
          x: Math.max(9, Math.min(width - w - 9, px)),
          y: Math.max(topLimit, Math.min(height - h - 47, py)),
          w,
          h,
        }
        if ([...faces, ...occupied].some((b) => hit(box, b, 4))) return
        options.push({ box, tx, ty, cost: Math.hypot(x - box.x - w / 2, y - box.y - h / 2) })
      }
      for (const sign of [side, -side]) {
        const tx = x + sign * dx * 0.95
        const ty = y + sign * dy * 0.95
        for (const off of [0, -1, 1]) {
          add(sign < 0 ? bounds.x - 18 - w : bounds.x + bounds.w + 18, y - h / 2 + off * (h + 7), tx, y)
          add(x - w / 2 + off * w * 0.55, sign < 0 ? bounds.y - 17 - h : bounds.y + bounds.h + 17, x, ty)
        }
      }
      const best = options.sort((a, b) => a.cost - b.cost)[0]
      if (best) {
        tag.place(best.box.x, best.box.y, best.tx, best.ty)
        occupied.push(best.box)
        continue
      }
    }
    if (!focused && !cluster) {
      const horiz = target.x - x,
        vert = target.y - y
      const sx = Math.sign(horiz),
        sy = Math.sign(vert)
      const candidates =
        labels.length < 5
          ? [
              [h > 25 ? 94 : 64, sy > 0 ? 76 : 32],
              [29, 48],
              [82, 13],
              [0, 39],
            ]
          : [
              [9, sy > 0 ? 65 : 39],
              [10, 32],
              [22, 36],
            ]
      let placed = false
      for (const [u, v] of candidates) {
        const px = target.x + sx * u - w * 0.5,
          py = target.y + sy * (v + h * 0.5) - h * 0.5
        const box = {
          x: Math.max(9, Math.min(width - w - 9, px)),
          y: Math.max(topLimit, Math.min(height - h - 47, py)),
          w,
          h,
        }
        if (occupied.some((other) => hit(box, other, 5))) continue
        if (target.x < 0 || target.x > width || target.y < 0 || target.y > height) continue
        tag.place(box.x, box.y, target.x, target.y)
        occupied.push(box)
        placed = true
        break
      }
      if (placed) continue
    }
    const primary = Math.abs(x - width / 2) / width > (Math.abs(y - height / 2) / height) * 1.4
    const hor = [side, 0],
      vert = [0, vertical],
      diag = [side, vertical]
    const candidates = primary ? [hor, vert, diag] : [vert, hor, diag]
    candidates.push([0, -vertical], [-side, 0], [side, -vertical], [-side, vertical])
    let done = false
    for (const [a, b] of candidates) {
      const tx = x + a * dx * 0.915,
        ty = y + b * dy * 0.94
      const px = tx + (a ? 20 * a + (a * w) / 2 : 0) - w / 2,
        py = ty + (b ? b * (cluster ? 36 : 26) + (b * h) / 2 : 0) - h / 2
      const box = {
        x: Math.max(9, Math.min(width - w - 9, px)),
        y: Math.max(topLimit, Math.min(height - h - 47, py)),
        w,
        h,
      }
      if (occupied.some((other) => hit(box, other, 4))) continue
      tag.place(box.x, box.y, tx, ty)
      occupied.push(box)
      done = true
      break
    }
    if (!done) {
      if (tag.selected) tag.place(Math.max(9, Math.min(width - w - 9, x - w / 2)), topLimit, x, y - dy)
      else tag.hide()
    }
  }
}
