import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { GPU, Observation, RenderSettings } from '../types'
import { disposeGraph, environment } from './geometry'
import { buildPackage, gpuPackage, isHBM } from './package'
import { type Surface, studio } from './palette'
import { jobLayers, processSM } from './jobLayers'

export interface JobFrame {
  gpu: GPU
  job: Observation
  theme: Surface
  animate: boolean
  reduced: boolean
}

interface Tag {
  label: HTMLElement
  path: SVGPathElement
  dot: SVGCircleElement
}

export function jobStage(holder: HTMLDivElement, initial: JobFrame, tags: Tag[], fail: () => void) {
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: true })
  const canvas = renderer.domElement
  holder.append(canvas)
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(-3, 3, 3, -3, 0.1, 40)
  const startAngle = 0.53
  let current = initial,
    width = 0,
    height = 0,
    dpr = 0
  const stack = jobLayers()
  stack.configure(current.job.layers)
  const elevation = () => 0.525 - 0.112 * Math.min(1, (stack.count - 1) / 8)
  camera.position.setFromSphericalCoords(12, Math.PI / 2 - elevation(), startAngle)
  const orbit = new OrbitControls(camera, canvas)
  let adjusted = false
  orbit.enablePan = false
  orbit.rotateSpeed = 0.49
  orbit.zoomSpeed = 0.86
  orbit.minZoom = 0.62
  orbit.maxZoom = 2.35
  orbit.minPolarAngle = 0.4
  orbit.maxPolarAngle = 1.36
  const sky = environment()
  scene.environment = sky
  const key = new T.DirectionalLight(0xf6fdff)
  key.position.set(-6, 7, -4)
  key.castShadow = true
  key.shadow.autoUpdate = false
  key.shadow.needsUpdate = true
  key.shadow.normalBias = 0.009
  key.shadow.bias = -0.00022
  Object.assign(key.shadow.camera, { top: 2.8, left: -2.8, right: 2.8, bottom: -2.8, near: 0.1, far: 19 })
  key.shadow.camera.updateProjectionMatrix()
  key.shadow.mapSize.set(1024, 1024)
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  const rim = new T.DirectionalLight(0xb6ccff)
  rim.position.set(3, 4, -8)
  const fill = new T.DirectionalLight(0xa1c8dd)
  fill.position.set(6, 4, 7)
  const hemi = new T.HemisphereLight(0xd0e2fa, 0x303541)
  const bounce = new T.DirectionalLight(0x9de8ff)
  bounce.position.set(-5, 1, 5)
  let hbm = isHBM(current.gpu)
  let chip = gpuPackage(buildPackage(hbm), current.gpu.index)
  scene.add(chip.root, stack.group, key, rim, hemi, fill, bounce)

  let raf = 0,
    disposed = false,
    dirty = true,
    visible = true,
    stalled = false
  let last = 0,
    time = 0,
    resetBeforeDraw = true
  const settings: RenderSettings = {
    quality: 'balanced',
    glow: true,
    shadows: true,
    reduced: false,
    animate: true,
  }

  // Anchor to the nearest visible corner. Keep leaders away from the die and
  // hide them when zooming has pushed their anchor off the canvas.
  function leader(tag: Tag, upper: boolean) {
    const hw = upper ? stack.width * 0.5 - 0.13 : 1.554
    const hd = upper ? stack.depth * 0.5 - 0.13 : 1.25
    const y = upper ? stack.high : 0.44
    const s = upper ? -1 : 1
    const label = tag.label
    const tx = label.offsetLeft + (upper ? label.offsetWidth : 0)
    const ty = label.offsetTop + label.offsetHeight * 0.5
    let best = Infinity,
      px = 0,
      py = 0
    for (const i of [-1, 1])
      for (const j of [-1, 1]) {
        const v = new T.Vector3(hw * i, y, hd * j).project(camera)
        const x = (1 + v.x) * width * 0.5,
          cy = (1 - v.y) * height * 0.5
        const score = Math.hypot(x - tx, cy - ty)
        if (score < best) {
          best = score
          px = x
          py = cy
        }
      }
    const hide = px < 4 || px > width - 4 || py < 4 || py > height - 4 || s * (tx - px) < 6
    tag.dot.style.visibility = tag.path.style.visibility = hide ? 'hidden' : 'visible'
    if (hide) return
    const bend = px + s * Math.min(Math.abs(ty - py) * 1.02, Math.abs(tx - px) * 0.75)
    tag.path.setAttribute('d', 'M' + tx + ' ' + ty + ' H' + bend + ' L' + px + ' ' + py)
    tag.dot.setAttribute('cx', String(px))
    tag.dot.setAttribute('cy', String(py))
  }

  // Fit both footprints to an orthographic projection. The stack rises
  // relative to the die; the focus of rotation stays on its central axis.
  function frame() {
    const count = stack.count
    stack.configure(current.job.layers, Math.min(0.56, Math.max(0, height / width - 0.91) * 1.38))
    if (count !== stack.count && !adjusted) control('reset')
    const a = orbit.getAzimuthalAngle(),
      b = orbit.getPolarAngle()
    stack.turn(a)
    const x = Math.abs(Math.sin(a)),
      z = Math.abs(Math.cos(a))
    const bottom = -Math.cos(b) * (x * 1.775 + z * 1.48)
    const top = Math.sin(b) * stack.high + Math.cos(b) * (x * stack.width + z * stack.depth) * 0.5
    const side = 3.55 * z + 2.96 * x
    const padX = Math.max(10, width * 0.045)
    const tight = width < 520 || width / height < 0.94
    const padY = tight ? Math.min(49, height * 0.164) : Math.max(17, height * 0.072)
    const units = Math.max(1, Math.min((width - 2 * padX) / side, (height - 2 * padY) / (top - bottom)))
    const w = width / (2 * units),
      h = height / (2 * units)
    const center = (bottom + top) / 2
    Object.assign(camera, { left: -w, right: w, top: center + h, bottom: center - h })
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    leader(tags[0], true)
    leader(tags[1], false)
    dirty = false
  }
  function schedule() {
    if (!raf && !disposed && !stalled && visible && !document.hidden && width && height)
      raf = requestAnimationFrame(draw)
  }
  function invalidate() {
    dirty = true
    schedule()
  }
  function turn() {
    adjusted = true
    invalidate()
  }
  function resize() {
    width = holder.clientWidth
    height = holder.clientHeight
    if (!width || !height) return
    dpr = window.devicePixelRatio
    renderer.setPixelRatio(Math.min(2, dpr))
    renderer.setSize(width, height, false)
    invalidate()
  }
  function draw(now: number) {
    raf = 0
    if (disposed || !visible || document.hidden || !width || !height) return
    // Keep sample and camera changes responsive on high-refresh displays
    // without rerendering the same animation on every 120 Hz tick.
    if (!dirty && last && now - last < 12) {
      schedule()
      return
    }
    try {
      if (window.devicePixelRatio !== dpr) resize()
      const { theme, gpu, job, animate, reduced } = current
      const moving = animate && !reduced
      const sm = processSM(gpu, job.sm)
      const deviceActive = (gpu.util ?? 0) > 0 || (gpu.memUtil ?? 0) > 0
      const dt = moving && last ? Math.max(0, Math.min(0.075, (now - last) / 1000)) : 0
      last = moving ? now : 0
      if (dirty) frame()
      settings.animate = moving
      settings.reduced = reduced
      if ((gpu.util ?? 0) > 0) time += dt
      chip.update(
        gpu,
        false,
        false,
        false,
        true,
        settings,
        theme,
        time,
        dt,
        resetBeforeDraw || !dt || !deviceActive ? 1 : 1 - Math.exp(-11 * dt),
      )
      resetBeforeDraw = false
      stack.update(sm, theme === 'light', dt)
      renderer.render(scene, camera)
      if (moving && ((sm ?? 0) > 0 || deviceActive)) schedule()
    } catch (e) {
      stalled = true
      console.error('Job scene unavailable', e)
      fail()
    }
  }
  function sync(next: JobFrame) {
    const old = current
    current = next
    if (hbm !== isHBM(next.gpu)) {
      hbm = !hbm
      disposeGraph(chip.root)
      chip = gpuPackage(buildPackage(hbm), next.gpu.index)
      scene.add(chip.root)
      key.shadow.needsUpdate = true
      resetBeforeDraw = true
    }
    if (
      old.gpu.index !== next.gpu.index ||
      old.gpu.uuid !== next.gpu.uuid ||
      old.job.started !== next.job.started
    )
      resetBeforeDraw = true
    const palette = studio[next.theme]
    scene.environmentIntensity = palette.environment
    key.intensity = palette.key
    fill.intensity = palette.fill
    hemi.intensity = palette.hemisphere
    bounce.intensity = palette.bounce
    rim.intensity = palette.rim
    invalidate()
  }
  function control(action: 'in' | 'out' | 'reset') {
    if (action === 'reset') {
      camera.position.setFromSphericalCoords(12, Math.PI / 2 - elevation(), startAngle)
      camera.zoom = 1
    } else
      camera.zoom = T.MathUtils.clamp(
        camera.zoom * (action === 'in' ? 1.18 : 1 / 1.18),
        orbit.minZoom,
        orbit.maxZoom,
      )
    orbit.update()
    if (action === 'reset') adjusted = false
    invalidate()
  }
  function visibility() {
    cancelAnimationFrame(raf)
    last = raf = 0
    resetBeforeDraw = true
    invalidate()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(holder)
  const view = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    visibility()
  })
  view.observe(holder)
  orbit.addEventListener('change', turn)
  document.addEventListener('visibilitychange', visibility)
  resize()
  sync(current)
  function dispose() {
    disposed = true
    observer.disconnect()
    view.disconnect()
    cancelAnimationFrame(raf)
    document.removeEventListener('visibilitychange', visibility)
    orbit.removeEventListener('change', turn)
    orbit.dispose()
    disposeGraph(chip.root)
    disposeGraph(stack.group)
    key.shadow.dispose()
    sky.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
    canvas.remove()
  }
  return { sync, dispose, control }
}
