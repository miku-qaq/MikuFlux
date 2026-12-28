import * as T from 'three'
import { rig } from './camera'
import { environment } from './geometry'
import { projectLabels } from './labels'
import { studio } from './palette'
import { buildModel, topology } from './model'
import { crossLayer, transit } from './transit'
import type { TwinProps } from '../types'

export function engine(
  parent: HTMLElement,
  initial: TwinProps,
  onFailure: (error: unknown) => void,
  onReady?: () => void,
) {
  let p = initial
  const scene = new T.Scene()
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'high-performance' })
  const canvas = renderer.domElement
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;cursor:grab'
  canvas.setAttribute('aria-label', '3D Digital Twin')
  parent.append(canvas)
  const sky = environment()
  scene.environment = sky
  const key = new T.DirectionalLight(0xf6fdff)
  key.position.set(-9, 6, -6)
  key.castShadow = true
  key.shadow.autoUpdate = false
  key.shadow.normalBias = 0.012
  key.shadow.bias = -0.00028
  key.shadow.radius = 3
  key.shadow.mapSize.set(1024, 1024)
  renderer.shadowMap.type = T.PCFShadowMap
  const rim = new T.DirectionalLight(0x96c4f0)
  rim.position.set(3, 2, -8)
  const bounce = new T.DirectionalLight(0xbcd5e1)
  bounce.position.set(-2, 1, 9)
  const fill = new T.DirectionalLight(0xa1ccd8)
  fill.position.set(6, 3, 7)
  const skyLight = new T.HemisphereLight(0xd0e5ff, 0x283340)
  scene.add(key, rim, fill, bounce, skyLight)
  function lighting() {
    const palette = studio[p.theme]
    scene.environmentIntensity = palette.environment
    key.intensity = palette.key
    rim.intensity = palette.rim
    bounce.intensity = palette.bounce
    fill.intensity = palette.fill
    skyLight.intensity = palette.hemisphere
  }
  lighting()
  let graph = buildModel(parent, () => p)
  let signature = topology(p)
  scene.add(graph.root)
  function shadows() {
    renderer.shadowMap.enabled = p.settings.shadows
    const r = Math.hypot(graph.grid.width, graph.grid.depth) * 0.525
    Object.assign(key.shadow.camera, {
      top: r,
      left: -r,
      bottom: -r,
      right: r,
      far: Math.max(32, 2 * r + 20),
    })
    key.shadow.camera.updateProjectionMatrix()
    key.shadow.needsUpdate = true
  }
  shadows()
  let stopped = false,
    frame = 0,
    width = 0,
    height = 0,
    time = 0,
    last = 0,
    frames = 0,
    fpsStart = 0,
    first = true
  let screenRatio = 0,
    adaptive = 1,
    force = true,
    refreshLabels = true,
    jump = true
  let hover: ReturnType<typeof graph.pick>
  function wake() {
    if (!stopped && !frame && !document.hidden) frame = requestAnimationFrame(draw)
  }
  const view = rig(
    canvas,
    () => p,
    () => graph,
    wake,
  )
  let crossing: ReturnType<typeof transit> | undefined
  function finishCrossing() {
    if (!crossing) return
    crossing.dispose()
    crossing = undefined
    view.settle()
    refreshLabels = true
  }
  function resolution() {
    screenRatio = window.devicePixelRatio
    const cap = { low: 1, balanced: 1.7, high: 2.35 }[p.settings.quality]
    renderer.setPixelRatio(Math.max(0.8, Math.min(screenRatio, cap) * adaptive))
    renderer.setSize(width, height, false)
    force = true
    wake()
  }
  function resize() {
    const w = parent.clientWidth,
      h = parent.clientHeight
    if (!w || !h || (width === w && height === h)) return
    width = w
    height = h
    parent.style.setProperty('--mf-twin-height', h + 'px')
    resolution()
    view.resize(w, h, true)
    refreshLabels = true
  }
  const observer = new ResizeObserver(resize)
  observer.observe(parent)
  resize()

  let presented = false
  function render(now: number) {
    if (!width || !height || document.hidden) return
    if (screenRatio !== window.devicePixelRatio) resolution()
    const moving = p.settings.animate && !p.settings.reduced
    // WKWebView's 60 Hz callbacks have a little jitter. A 12 ms gate
    // avoids dropping early frames while still skipping 120 Hz duplicates.
    const interval = !document.hasFocus() ? 61 : p.settings.quality === 'low' ? 30 : 12
    if (!force && last > 0 && now - last < interval) {
      wake()
      return
    }
    const dt = last ? Math.min((now - last) / 1000, 0.08) : 1 / 60
    const cameraMoved = view.update(dt, p.orbit && moving)
    if (!force && !cameraMoved && !moving) return
    if (view.progress >= 1) finishCrossing()
    last = now
    if (moving) time += dt
    const blend = jump || !moving ? 1 : 1 - Math.exp(-8 * dt)
    graph.update(time, moving ? dt : 0, blend, hover, p.settings.quality !== 'low' || view.distance < 14)
    if (cameraMoved || refreshLabels) {
      if ('project' in graph) graph.project(view.camera(), width, height)
      else
        projectLabels(
          graph.labels,
          view.camera(),
          width,
          height,
          p.focused,
          p.cluster,
          graph.hasPeers,
          !!p.sample?.gpus.some((g) => g.pciPath),
        )
      const visibility = T.MathUtils.smoothstep(view.progress, 0.66, 0.94)
      for (const label of graph.labels) label.fade(visibility)
    }
    if (crossing) crossing.draw(view.progress)
    else renderer.render(scene, view.camera())
    if (!presented) {
      presented = true
      // Defer the overlay removal until the WebGL canvas has had a compositing pass.
      requestAnimationFrame(() => {
        if (!stopped) onReady?.()
      })
    }
    force = refreshLabels = jump = false
    frames++
    if (first) {
      first = false
      fpsStart = now
      frames = 0
    }
    if (moving && now - fpsStart >= 1250) {
      const fps = (1000 * frames) / (now - fpsStart)
      p.onFps(Math.round(fps))
      if (moving && document.hasFocus() && p.settings.quality !== 'low' && fps < 35 && adaptive > 0.71) {
        adaptive = Math.max(0.7, adaptive - 0.1)
        resolution()
      }
      fpsStart = now
      frames = 0
    }
    if (moving || cameraMoved) wake()
  }
  function draw(now: number) {
    frame = 0
    if (stopped) return
    try {
      render(now)
    } catch (error) {
      dispose()
      onFailure(error)
    }
  }
  function hit(event: MouseEvent) {
    const r = canvas.getBoundingClientRect()
    return graph.pick(
      ((event.clientX - r.left) * 2) / r.width - 1,
      1 - ((event.clientY - r.top) * 2) / r.height,
      view.camera(),
    )
  }
  function hoverAt(event?: PointerEvent) {
    if (crossing && view.progress < 0.68) return
    if (event?.buttons) {
      canvas.style.cursor = 'grabbing'
      return
    }
    const next = event ? hit(event) : undefined
    canvas.style.cursor = next ? 'pointer' : 'grab'
    if (next === hover) return
    hover = next
    force = refreshLabels = true
    wake()
  }
  const leave = () => hoverAt()
  function preview(id: number | null) {
    if (stopped || p.cluster || (p.focused && id !== null)) return
    hover = id === null ? undefined : { type: 'gpu', key: id }
    force = refreshLabels = true
    wake()
  }
  function click(e: MouseEvent) {
    if (view.dragging || (crossing && view.progress < 0.68)) return
    const action = hit(e)
    if (!action) {
      if (!p.cluster) p.onSelect(null)
      return
    }
    if (action.type === 'gpu') p.onSelect(action.key, e.detail >= 2)
    if (action.type === 'host') p.onHost(p.hosts[action.key].name)
    if (action.type === 'link') p.onLink(p.sample!.links[action.key])
  }
  function visible() {
    finishCrossing()
    cancelAnimationFrame(frame)
    frame = 0
    first = force = jump = true
    last = frames = 0
    wake()
  }
  canvas.addEventListener('pointermove', hoverAt)
  canvas.addEventListener('pointerleave', leave)
  canvas.addEventListener('click', click)
  document.addEventListener('visibilitychange', visible)
  function sync(next: TwinProps) {
    if (stopped) return
    const old = p
    p = next
    if (old.theme !== p.theme) lighting()
    const sig = topology(p)
    const changed = sig !== signature
    if (
      changed ||
      old.camera.id !== p.camera.id ||
      old.ortho !== p.ortho ||
      p.settings.reduced ||
      !p.settings.animate
    )
      finishCrossing()
    let anchor
    if (changed) {
      const previous = graph
      graph = buildModel(parent, () => p)
      if (presented && !document.hidden && !p.settings.reduced && p.settings.animate)
        anchor = crossLayer(old, p, previous, graph)
      if (anchor) crossing = transit(renderer, scene, previous, view.camera(), anchor)
      else previous.dispose()
      scene.add(graph.root)
      signature = sig
      hover = undefined
      canvas.style.cursor = 'grab'
      jump = true
    }
    if (changed || old.settings.shadows !== p.settings.shadows) shadows()
    if (old.settings.quality !== p.settings.quality) {
      adaptive = 1
      resolution()
    }
    if (anchor) {
      view.change(p.focused ? 'focus' : 'reset')
      view.fly(0.72, anchor)
    } else if (old.camera.id !== p.camera.id) view.change(p.camera.action, changed)
    else if (p.ortho !== old.ortho) view.change(view.preset, true)
    else if (changed || p.focused !== old.focused || (p.focused && p.selected !== old.selected))
      view.change(p.focused ? 'focus' : 'reset', changed)
    if (
      (old.sample?.ts ?? 0) > (p.sample?.ts ?? 0) ||
      Math.abs((old.sample?.ts ?? 0) - (p.sample?.ts ?? 0)) > (p.sample?.interval ?? 1) * 1600
    )
      jump = true
    if (
      (!p.sample?.demo && old.sample !== p.sample) ||
      old.phaseMark?.phase !== p.phaseMark?.phase ||
      old.fabric !== p.fabric ||
      old.relations !== p.relations ||
      (!!p.logical && old.sample !== p.sample) ||
      old.selected !== p.selected ||
      old.focused !== p.focused ||
      changed ||
      old.lang !== p.lang ||
      old.ortho !== p.ortho ||
      p.cluster
    )
      refreshLabels = true
    if (old.settings.animate !== p.settings.animate || old.settings.reduced !== p.settings.reduced) {
      first = jump = true
      frames = last = 0
      p.onFps(0)
    }
    force = true
    wake()
  }
  function dispose() {
    if (stopped) return
    stopped = true
    cancelAnimationFrame(frame)
    observer.disconnect()
    document.removeEventListener('visibilitychange', visible)
    canvas.removeEventListener('pointermove', hoverAt)
    canvas.removeEventListener('pointerleave', leave)
    canvas.removeEventListener('click', click)
    view.dispose()
    finishCrossing()
    graph.dispose()
    key.shadow.dispose()
    sky.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
    canvas.remove()
  }
  return { sync, dispose, preview }
}
