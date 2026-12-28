// Loaded by the WebGL harness in a blank, local page. The same opaque surfaces
// must win the depth test regardless of whether we submit their supports first.
import * as T from 'three'
import { demoSample, servers } from '../src/demo'
import { rig } from '../src/twin/camera'
import { buildModel } from '../src/twin/model'

export function checkDepth() {
  return [...depthFor(false), ...depthFor(true)]
}

function depthFor(logical) {
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true })
  const width = 1372,
    height = 806
  renderer.setSize(width, height)
  const canvas = renderer.domElement
  const gl = renderer.getContext()
  const sample = demoSample(servers[1], 5, 'idle', 1712345025000)
  const props = {
    logical,
    lang: 'zh',
    theme: 'light',
    sample,
    cluster: false,
    selected: null,
    ortho: false,
    settings: { reduced: true, quality: 'balanced', shadows: false, glow: false },
  }
  const model = buildModel(document.createElement('div'), () => props)
  const scene = new T.Scene()
  scene.add(model.root, new T.AmbientLight(0xffffff, 2))
  const view = rig(
    canvas,
    () => props,
    () => model,
    () => {},
  )
  const surfaces = []
  model.root.traverse((m) => {
    if (!m.isMesh || m.material.transparent) return
    if (m.material.map || m.material.uniforms?.rate) surfaces.push(m)
  })
  const report = []
  try {
    if (surfaces.length !== (logical ? 10 : 11))
      throw Error('Expected five die and memory pairs plus the board mask in board mode')
    model.update(0, 0, 1, undefined, true)
    view.resize(width, height, true)
    const wheel = (init) => {
      canvas.dispatchEvent(new WheelEvent('wheel', init))
      view.update(1, false)
    }
    // Five GPUs, long axis nearly vertical. The empty corners and distant
    // memory banks were intermittently replaced by large grey polygons.
    const portrait = { shiftKey: true, deltaX: (-320 * 0.006) / 0.0042, deltaY: -94 }
    wheel(portrait)
    for (const x of [-0.5, 0.5])
      for (const z of [-0.5, 0.5]) {
        const corner = new T.Vector3(x * model.grid.width, 0, z * model.grid.depth).project(view.camera())
        if (Math.abs(corner.y) > 0.87 || Math.abs(corner.x) > 0.95)
          throw Error('Rotated board extends into the toolbar or timeline')
      }
    view.change('reset', true)
    wheel({ deltaY: 135 })
    wheel({ deltaY: 135 })
    const manual = view.distance
    wheel(portrait)
    if (Math.abs(manual - view.distance) > 1e-5) throw Error('Rotation reset manual zoom')
    const pixels = (order) => {
      for (const surface of surfaces) surface.renderOrder = order
      renderer.render(scene, view.camera())
      const bytes = new Uint8Array(width * height * 4)
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes)
      return new Uint32Array(bytes.buffer)
    }
    function compare(label) {
      const a = pixels(-1),
        b = pixels(1)
      let changed = 0,
        drawn = 0
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) changed++
        if (a[i]) drawn++
      }
      report.push({
        label: (logical ? 'logic ' : 'board ') + label,
        distance: +view.distance.toFixed(2),
        drawn,
        changed,
      })
    }
    compare('five GPUs')
    wheel({ shiftKey: true, deltaX: 3, deltaY: 2 })
    compare('small rotation')
    wheel({ deltaY: 225 })
    compare('zoom out')
    props.ortho = true
    view.change('top', true)
    view.update(1, false)
    compare('orthographic')
    return report
  } finally {
    view.dispose()
    model.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }
}
