import * as T from 'three'
import type { LogicalDevice, LogicalPlan } from './logicalPlan'
import type { logicalLayout } from './logicalLayout'
import { createLabel } from './labels'
import type { TwinProps, Link } from '../types'
import type { Point } from './geometry'

type Rect = { x: number; y: number; w: number; h: number }
const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.w + 5 && b.x < a.x + a.w + 5 && a.y < b.y + b.h + 5 && b.y < a.y + a.h + 5
const pct = (n?: number | null) => (n == null ? '—' : Math.round(n) + '%')

export function makeHud(
  parent: HTMLElement,
  props: () => TwinProps,
  initial: LogicalPlan,
  layout: ReturnType<typeof logicalLayout>,
) {
  const hud = document.createElement('div')
  hud.className = 'mf-logic-hud'
  parent.append(hud)
  let plan = initial
  const ordered = initial.devices.slice().sort((a, b) => a.slot - b.slot)
  const labels = ordered.map(({ gpu, slot }) => {
    const tag = createLabel(hud, (focus) => props().onSelect(gpu.index, focus))
    const point = layout.grid.slots[slot]
    tag.anchor.set(point.x, 0.65, point.z)
    return tag
  })
  const workload = ordered.map(({ slot, gpu }) => {
    const button = document.createElement('button')
    button.className = 'mf-logic-work'
    button.type = 'button'
    button.dataset.gpu = String(gpu.index)
    button.onclick = () => {
      const job = plan.devices.find((d) => d.slot === slot)?.jobs[0]
      if (job && props().onJob) props().onJob!(job)
      else props().onSelect(gpu.index, false)
    }
    hud.append(button)
    return button
  })
  const names = (layout.roots.length ? layout.roots : [undefined]).map((node) => {
    const name = document.createElement('div')
    name.className = 'mf-logic-hub'
    name.dataset.id = node?.id ?? 'host'
    hud.append(name)
    const point = node ? layout.hubs.get(node.id)! : { x: 0, z: layout.center }
    const group = node ? initial.devices.filter((d) => node.gpus.includes(d.gpu.index)) : initial.devices
    const nodes = new Set(group.map((d) => d.node))
    const affinity = nodes.size === 1 && group[0]?.node != null ? 'NUMA ' + group[0].node : ''
    return { name, point, node, affinity }
  })
  let last = ''
  let showPeers = false
  const note = (d: LogicalDevice, zh: boolean, dense: boolean) => {
    const g = d.gpu
    const v = g.memUsed != null ? (g.memUsed / 1024).toFixed(1) + ' GiB' : '—'
    return (
      (dense ? '' : zh ? '显存 ' : 'VRAM ') + v + (d.pids == null ? (zh ? ' · 进程未知' : ' · PID —') : '')
    )
  }
  function update(next: LogicalPlan, chosen: number | null, peers: boolean, pairs: Link[]) {
    const p = props(),
      zh = p.lang === 'zh'
    const compact = next.devices.length > 8 || parent.clientHeight < 385 || parent.clientWidth < 555
    const dense = !compact && (next.devices.length >= 6 || parent.clientWidth < 755)
    const key = [dense, chosen, p.selected, p.lang, p.theme, p.focused, peers, compact].join('/')
    if (plan === next && last === key) return
    plan = next
    last = key
    showPeers = peers
    const sys = p.sample?.system
    for (const { name, node, affinity } of names) {
      name.textContent = node
        ? [affinity, 'PCI ' + node.id].filter(Boolean).join('  ·  ')
        : [zh ? '主机' : 'Host', sys?.cpu == null ? '' : 'CPU ' + pct(sys.cpu)].filter(Boolean).join('  ·  ')
    }
    for (const d of plan.devices) {
      const { gpu: g, slot, pids, jobs } = d
      const tag = labels[slot]
      const target = g.index === chosen || g.index === p.selected
      const kind = peers ? pairs.find((l) => l.from === g.index || l.to === g.index)?.kind : undefined
      tag.data(
        g,
        target,
        zh,
        p.theme,
        compact,
        0,
        g.index !== p.selected ? kind : undefined,
        undefined,
        undefined,
        compact ? '' : note(d, zh, dense),
        dense,
      )
      tag.element.title = g.name + '  ·  ' + (d.bus ?? '') + '  ' + (d.node == null ? '' : 'NUMA ' + d.node)
      const button = workload[slot]
      const job = jobs[0]
      const count = pids?.length ?? 0
      button.hidden = !count
      if (count) {
        const o = job?.observation
        const rank = o?.scope === 'owner' && o.rank != null ? 'R' + o.rank + '  ·  ' : ''
        const pid = job?.process.pid ?? pids![0]
        button.textContent = job
          ? rank + 'PID ' + pid + (count > 1 ? '  +' + (count - 1) : '') + '  ›'
          : count + (zh ? ' 个进程' : count === 1 ? ' process' : ' processes')
        button.title = job
          ? (zh ? '查看任务孪生' : 'Open job twin') + ' · PID ' + pid
          : zh
            ? '查看设备进程'
            : 'Inspect processes'
      }
    }
  }

  function project(camera: T.Camera, width: number, height: number) {
    const p = props()
    const at = (pos: Point, y: number) => {
      const pt = new T.Vector3(pos.x, y, pos.z).project(camera)
      return { x: ((pt.x + 1) * width) / 2, y: ((1 - pt.y) * height) / 2, visible: pt.z > -1 && pt.z < 1 }
    }
    const occupied: Rect[] = [
      { x: 0, y: 0, w: width, h: height < 360 ? 42 : 54 },
      { x: 9, y: 45, w: width < 600 ? 236 : 355, h: 49 },
      { x: width - 64, y: height - 126, w: 64, h: 84 },
      { x: 0, y: height - 40, w: width, h: 40 },
    ]
    if (parent.querySelector('.mf-peers')) occupied.push({ x: 11, y: height - 88, w: 335, h: 41 })
    function place(el: HTMLElement, r: Rect) {
      el.style.visibility = 'visible'
      el.style.transform = 'translate3d(' + Math.round(r.x) + 'px,' + Math.round(r.y) + 'px,0)'
      occupied.push(r)
    }
    const clear = (b: Rect) =>
      b.x >= 6 &&
      b.y >= 4 &&
      b.x + b.w <= width - 6 &&
      b.y + b.h <= height - 4 &&
      !occupied.some((q) => overlap(b, q))
    for (const { name, point } of names) {
      const pos = at(point, 0.44)
      const w = name.offsetWidth,
        h = name.offsetHeight
      const b = { x: pos.x - w / 2, y: pos.y - h / 2, w, h }
      if (!p.focused && !showPeers && pos.visible && clear(b) && width > 440 && height > 330) place(name, b)
      else name.style.visibility = 'hidden'
    }
    const list = labels
      .map((tag, i) => {
        const c = at(tag.anchor, 0.64)
        const bounds = [-1, 1].flatMap((a) =>
          [-1, 1].flatMap((b) =>
            [-0.28, 0.69].map((y) => at({ x: tag.anchor.x + a * 2, z: tag.anchor.z + b * 1.66 }, y)),
          ),
        )
        const xs = bounds.map((b) => b.x),
          ys = bounds.map((b) => b.y)
        const face = {
          x: Math.min(...xs),
          y: Math.min(...ys),
          w: Math.max(...xs) - Math.min(...xs),
          h: Math.max(...ys) - Math.min(...ys),
        }
        return { tag, i, c, face }
      })
      .sort((a, b) => Number(b.tag.selected) - Number(a.tag.selected))
    const faces = list.map(({ face }) => face)
    for (const { tag, i, c, face } of list) {
      const task = workload[i]
      task.style.visibility = 'hidden'
      if (
        !c.visible ||
        c.x < 0 ||
        c.x > width ||
        c.y < 0 ||
        c.y > height ||
        (p.focused && ordered[i].gpu.index !== p.selected)
      ) {
        tag.hide()
        continue
      }
      const w = tag.width,
        h = tag.height
      const right = c.x > width / 2
      const side = right ? 1 : -1,
        vertical = c.y > height / 2 ? 1 : -1
      const options: { r: Rect; tx: number; ty: number; score: number }[] = []
      function offer(x: number, y: number, ax: number, ay: number, priority: number) {
        const r = {
          x: T.MathUtils.clamp(x, 7, width - w - 7),
          y: T.MathUtils.clamp(y, 58, height - 48 - h),
          w,
          h,
        }
        if (!clear(r)) return
        const blocked = faces.some((f) => overlap(f, r))
        const score = (blocked ? 320 : 0) + priority + Math.hypot(c.x - r.x - w / 2, c.y - r.y - h / 2)
        options.push({ r, tx: c.x + ax * face.w * 0.29, ty: c.y + ay * face.h * 0.265, score })
      }
      for (const sign of [side, -side]) {
        for (const j of [0, 1, -1]) {
          offer(
            sign < 0 ? face.x - w - 15 : face.x + face.w + 15,
            c.y - h / 2 + j * (h + 9),
            sign,
            0,
            sign === side ? 0 : 72,
          )
          offer(
            c.x - w / 2 + j * w * 0.78,
            sign < 0 ? face.y - h - 12 : face.y + face.h + 12,
            0,
            sign,
            sign === vertical ? 16 : 84,
          )
        }
      }
      for (const j of [0, -1, 1, -2, 2]) {
        offer(c.x - w / 2, c.y - h / 2 + vertical * (face.h * 0.38 + j * (h + 6)), 0, vertical, 66)
      }
      // Long product labels may need to move along the clear margin above
      // or below a row, especially where the view controls occupy a corner.
      if (options.every((o) => o.score >= 320)) {
        for (const sign of [vertical, -vertical]) {
          for (const offset of [0, -0.3, 0.3, -0.6, 0.6]) {
            for (const extra of [0, 24, 52, 80]) {
              offer(
                c.x - w / 2 + offset * w,
                sign < 0 ? face.y - h - 8 - extra : face.y + face.h + 8 + extra,
                0,
                sign,
                sign === vertical ? 26 : 90,
              )
            }
          }
        }
      }
      const best = options.sort((a, b) => a.score - b.score)[0]
      if (!best) {
        tag.hide()
        continue
      }
      tag.place(best.r.x, best.r.y, best.tx, best.ty)
      occupied.push(best.r)
    }
    for (const { tag, i, face, c } of list) {
      const btn = workload[i]
      if (btn.hidden || tag.element.style.visibility === 'hidden') continue
      const w = btn.offsetWidth,
        h = btn.offsetHeight
      const a = at({ x: tag.anchor.x, z: tag.anchor.z - 0.76 }, 1.15)
      for (const y of [a.y - h / 2, face.y - h * 0.36, face.y + face.h - h * 0.68]) {
        const r = { x: c.x - w / 2, y, w, h }
        if (clear(r)) {
          place(btn, r)
          break
        }
      }
    }
  }
  return { labels, update, project, detach: () => hud.remove() }
}
