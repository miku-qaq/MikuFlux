import * as T from 'three'
import type { CameraAction, TwinProps } from '../types'
import type { buildModel } from './model'

const fov = 28,
  half = Math.tan((fov * Math.PI) / 360)
const standard = { az: 0.463, elevation: 0.683 }
type View = { az: number; elevation: number; distance: number; center: T.Vector3 }
export type FrameChange = { source: T.Vector3; target: T.Vector3; ratio: number }

// The PCB mask and the memory displays sit only 0.001 above their supports.
// A fixed 0.05 near plane loses that separation at normal five-card distances.
// Project a conservative box onto the camera axis, including the soft contact
// shadow (1.26 × 1.17 of the footprint) and the raised PCI route markers.
export function fitDepth(
  cam: T.PerspectiveCamera | T.OrthographicCamera,
  grid: { width: number; depth: number },
) {
  cam.updateMatrixWorld()
  const m = cam.matrixWorldInverse.elements
  const center = -m[14] // Depth of the world origin, even after panning.
  const extent = 0.75 * (Math.abs(m[2]) * grid.width + Math.abs(m[10]) * grid.depth) + 1.75 * Math.abs(m[6])
  // When zooming over a large board the eye can be inside its footprint.
  // Even the lowest ray cannot reach the top of the scene before this depth.
  const above = cam instanceof T.PerspectiveCamera ? (cam.position.y - 1.75) / (1 + half) : 0
  cam.near = Math.max(0.05, center - extent, above)
  cam.far = Math.max(cam.near + 1, center + extent)
  cam.updateProjectionMatrix()
}

/** Keep every corner inside a safe screen area, including the near-side
 * perspective expansion. Orthographic and perspective modes share the
 * field height at the target so switching projection does not reset zoom. */
export function rig(
  canvas: HTMLCanvasElement,
  props: () => TwinProps,
  model: () => ReturnType<typeof buildModel>,
  wake: () => void,
) {
  const perspective = new T.PerspectiveCamera(fov)
  const ortho = new T.OrthographicCamera()
  const current: View = { ...standard, distance: 24, center: new T.Vector3() }
  const goal: View = { ...standard, distance: 24, center: new T.Vector3() }
  let flight: { from: View; pivot: T.Vector3; elapsed: number; duration: number } | undefined
  let width = 1,
    height = 1,
    dirty = true,
    dragging = false
  let preset: CameraAction = 'reset'
  let fitRotation = true
  let pointer: number | undefined,
    lastX = 0,
    lastY = 0,
    downX = 0,
    downY = 0,
    pan = false
  const camera = () => (props().ortho ? ortho : perspective)
  function axes(az: number, elevation: number) {
    const back = new T.Vector3(
      Math.sin(az) * Math.cos(elevation),
      Math.sin(elevation),
      Math.cos(az) * Math.cos(elevation),
    )
    const right = new T.Vector3(Math.cos(az), 0, -Math.sin(az))
    const up = back.clone().cross(right)
    return { back, right, up }
  }
  function bounds(az: number, elevation: number, focus: boolean) {
    const { grid } = model()
    const { ortho, cluster, logical } = props()
    const { back, right, up } = axes(az, elevation)
    const x = (focus ? (logical ? 4.35 : 3.65) : grid.width) * 0.5,
      z = (focus ? (logical ? 3.84 : 3.06) : grid.depth) * 0.5
    const v = Math.max(0.31, (height - (cluster ? 171 : logical && !focus ? 154 : 123)) / height)
    const u = Math.max(0.52, (width - (focus ? 66 : 79)) / width)
    let d = 1
    const points: T.Vector3[] = []
    for (const a of [-x, x])
      for (const b of [-z, z])
        for (const c of [-0.5, cluster || logical ? 1.1 : 0.6]) {
          const corner = new T.Vector3(a, c, b)
          const point = new T.Vector3(corner.dot(right), corner.dot(up), corner.dot(back))
          points.push(point)
          d = Math.max(
            d,
            (ortho ? 0 : point.z) +
              Math.max(Math.abs(point.y) / v, (Math.abs(point.x) * height) / (width * u)) / half,
          )
        }
    // Perspective makes the near corner much larger. Re-center the optical
    // target on the apparent bounds, then use the newly available margin.
    let dx = 0,
      dy = 0
    for (let pass = 0; pass < 3; pass++) {
      let x1 = Infinity,
        x2 = -Infinity,
        y1 = Infinity,
        y2 = -Infinity
      for (const pt of points) {
        const scale = ortho ? 1 : d / (d - pt.z)
        x1 = Math.min(x1, (pt.x - dx) * scale)
        x2 = Math.max(x2, (pt.x - dx) * scale)
        y1 = Math.min(y1, (pt.y - dy) * scale)
        y2 = Math.max(y2, (pt.y - dy) * scale)
      }
      dx += (x1 + x2) * 0.5
      dy += (y1 + y2) * 0.5
      d = (Math.max((y2 - y1) / v, ((x2 - x1) * height) / (width * u)) * 0.5) / half
    }
    return { d, offset: right.multiplyScalar(dx).addScaledVector(up, dy) }
  }
  // Rotating a wide board upright changes its projected height. Keep the
  // whole board visible until the user deliberately pans or zooms.
  function frameAngle() {
    if (!fitRotation || props().focused || props().cluster || preset === 'focus') return
    const { d, offset } = bounds(goal.az, goal.elevation, false)
    goal.distance = d
    goal.center.copy(offset)
  }
  function fly(duration: number, frame?: FrameChange) {
    if (frame) {
      current.center.sub(frame.source).multiplyScalar(frame.ratio).add(frame.target)
      current.distance *= frame.ratio
    }
    const pivot = frame && frame.ratio > 1 ? frame.target : props().focused ? goal.center : current.center
    flight = {
      from: { ...current, center: current.center.clone() },
      pivot: pivot.clone(),
      elapsed: 0,
      duration,
    }
    dirty = true
    wake()
  }
  function settle() {
    flight = undefined
    current.az = goal.az
    current.elevation = goal.elevation
    current.distance = goal.distance
    current.center.copy(goal.center)
    dirty = true
  }
  function change(action: CameraAction, instant = false, resizing = false) {
    const p = props()
    const focus = preset === 'focus' || action === 'focus'
    if (!resizing) flight = undefined
    if (action === 'in' || action === 'out') {
      fitRotation = false
      goal.distance = T.MathUtils.clamp(goal.distance * (action === 'in' ? 0.805 : 1.241), 3.3, 300)
    } else {
      fitRotation = true
      preset = action
      const i = p.sample?.gpus.findIndex((g) => g.index === p.selected) ?? -1
      const slot =
        !p.cluster && i >= 0 && (action === 'focus' || p.focused) ? model().grid.slots[i] : undefined
      let az =
        action === 'top' || action === 'front'
          ? 0
          : slot?.x !== undefined
            ? 0.326
            : p.logical
              ? 0.245
              : standard.az
      az += Math.round((current.az - az) / (Math.PI * 2)) * (Math.PI * 2)
      goal.az = az
      goal.elevation =
        action === 'top'
          ? 1.5707
          : action === 'front'
            ? 0.23
            : slot
              ? 0.843
              : p.logical
                ? 0.636
                : standard.elevation
      const { d, offset } = bounds(goal.az, goal.elevation, !!slot)
      goal.distance = d
      goal.center.set(slot?.x ?? 0, slot ? 0.3 : 0, slot?.z ?? 0).add(offset)
    }
    if (instant || p.settings.reduced) settle()
    else if (!resizing && focus && action !== 'in' && action !== 'out') fly(0.5)
    dirty = true
    wake()
  }
  function resize(w: number, h: number, instant: boolean) {
    width = Math.max(w, 1)
    height = Math.max(h, 1)
    perspective.aspect = width / height
    change(props().focused ? 'focus' : preset, instant && !flight, true)
  }
  function update(seconds: number, orbit: boolean) {
    if (orbit && pointer === undefined && !flight) {
      goal.az += seconds * 0.139
      frameAngle()
    }
    const motion = props().settings.reduced ? 1 : 1 - Math.exp(-seconds * (pointer === undefined ? 9 : 31))
    const moving =
      dirty ||
      !!flight ||
      Math.abs(current.az - goal.az) > 0.00015 ||
      Math.abs(current.distance - goal.distance) > 0.001 ||
      Math.abs(current.elevation - goal.elevation) > 0.0001 ||
      current.center.distanceToSquared(goal.center) > 0.000001
    if (!orbit && !moving) return false
    if (flight) {
      const { from, pivot, duration } = flight
      flight.elapsed += seconds
      const t = T.MathUtils.smoothstep(flight.elapsed, 0, duration)
      if (t >= 1 || props().settings.reduced) settle()
      else {
        current.az = T.MathUtils.lerp(from.az, goal.az, t)
        current.elevation = T.MathUtils.lerp(from.elevation, goal.elevation, t)
        // Interpolate projected offsets and log distance. The chosen rack
        // remains in view as the server board takes its place, at any zoom.
        current.distance = from.distance * Math.pow(goal.distance / from.distance, t)
        const a = ((1 - t) * current.distance) / from.distance,
          b = (t * current.distance) / goal.distance
        current.center
          .copy(from.center)
          .multiplyScalar(a)
          .addScaledVector(goal.center, b)
          .addScaledVector(pivot, 1 - a - b)
      }
    } else {
      current.az = T.MathUtils.lerp(current.az, goal.az, motion)
      current.elevation = T.MathUtils.lerp(current.elevation, goal.elevation, motion)
      current.distance = T.MathUtils.lerp(current.distance, goal.distance, motion)
      current.center.lerp(goal.center, motion)
    }
    const cam = camera()
    const { back } = axes(current.az, current.elevation)
    cam.position.copy(current.center).addScaledVector(back, current.distance)
    cam.lookAt(current.center)
    if (cam === ortho) {
      ortho.top = half * current.distance
      ortho.bottom = -ortho.top
      ortho.right = (ortho.top * width) / height
      ortho.left = -ortho.right
    }
    fitDepth(cam, model().grid)
    dirty = false
    return true
  }
  function onDown(e: PointerEvent) {
    if (pointer !== undefined) return
    pointer = e.pointerId
    canvas.setPointerCapture(pointer)
    dragging = false
    lastX = downX = e.clientX
    lastY = downY = e.clientY
    pan = e.button === 2 || e.shiftKey || e.button === 1
  }
  function onMove(e: PointerEvent) {
    if (e.pointerId !== pointer) return
    const dx = e.clientX - lastX,
      dy = e.clientY - lastY
    lastX = e.clientX
    lastY = e.clientY
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 3) dragging = true
    if (!dragging) return
    if (flight) settle()
    if (pan) {
      fitRotation = false
      const { right, up } = axes(goal.az, goal.elevation),
        step = (goal.distance * 2 * half) / height
      goal.center.addScaledVector(right, -dx * step).addScaledVector(up, dy * step)
    } else {
      goal.az -= dx * 0.006
      goal.elevation = T.MathUtils.clamp(goal.elevation + dy * 0.006, 0.085, 1.5707)
      frameAngle()
    }
    wake()
  }
  function onUp(e: PointerEvent) {
    if (pointer === e.pointerId) pointer = undefined
  }
  function wheel(e: WheelEvent) {
    e.preventDefault()
    if (flight) settle()
    if (e.shiftKey || (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 0.65)) {
      goal.az += e.deltaX * 0.0042
      goal.elevation = T.MathUtils.clamp(goal.elevation - e.deltaY * 0.003, 0.085, 1.5707)
      frameAngle()
    } else {
      fitRotation = false
      const factor = e.ctrlKey ? 0.011 : e.deltaMode === 1 ? 0.04 : 0.0018
      goal.distance = T.MathUtils.clamp(
        goal.distance * Math.exp(T.MathUtils.clamp(e.deltaY * factor, -0.42, 0.42)),
        3.3,
        300,
      )
    }
    wake()
  }
  const context = (e: MouseEvent) => e.preventDefault()
  canvas.addEventListener('contextmenu', context)
  canvas.addEventListener('wheel', wheel, { passive: false })
  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointermove', onMove)
  canvas.addEventListener('pointerup', onUp)
  canvas.addEventListener('pointercancel', onUp)
  function dispose() {
    canvas.removeEventListener('contextmenu', context)
    canvas.removeEventListener('wheel', wheel)
    canvas.removeEventListener('pointerdown', onDown)
    canvas.removeEventListener('pointermove', onMove)
    canvas.removeEventListener('pointerup', onUp)
    canvas.removeEventListener('pointercancel', onUp)
  }
  return {
    camera,
    change,
    fly,
    settle,
    get progress() {
      return flight ? flight.elapsed / flight.duration : 1
    },
    resize,
    update,
    dispose,
    get preset() {
      return preset
    },
    get dragging() {
      return dragging
    },
    get distance() {
      return current.distance
    },
  }
}
