import * as T from 'three'
import type { TwinProps } from '../types'
import type { buildModel } from './model'
import { fitDepth, type FrameChange } from './camera'

type Model = ReturnType<typeof buildModel>

// Both views are logical models, in different units. Relate the selected
// server's top plate to the board, without implying physical rack dimensions.
export function crossLayer(
  old: TwinProps,
  next: TwinProps,
  before: Model,
  after: Model,
): FrameChange | undefined {
  if (old.cluster === next.cluster || old.ortho !== next.ortho || old.theme !== next.theme) return
  const opening = old.cluster
  const cluster = opening ? old : next
  const sample = (opening ? next : old).sample
  if (!sample?.gpus.length) return
  const i = cluster.hosts.findIndex((h) => h.name === sample.host)
  const slot = (opening ? before : after).grid.slots[i]
  if (!slot || cluster.hosts[i].status !== 'online') return
  const { width, depth } = (opening ? after : before).grid
  const scale = Math.min(3.88 / width, 2.36 / depth)
  const rack = new T.Vector3(slot.x, 0.88, slot.z)
  const board = new T.Vector3(0, 0.12, 0)
  return opening
    ? { source: rack, target: board, ratio: 1 / scale }
    : { source: board, target: rack, ratio: scale }
}

// Two live 3D projections briefly coincide. Only the outgoing geometry is
// retained, with the previous sample frozen and no stale clickable labels.
// Use one extra color texture and the same WebGL context, never a CPU readback.
export function transit(
  renderer: T.WebGLRenderer,
  scene: T.Scene,
  previous: Model,
  camera: T.Camera,
  frame: FrameChange,
) {
  const outgoing = new T.Scene()
  outgoing.environment = scene.environment
  const lights: { light: T.Light; clone: T.Light }[] = []
  for (const light of scene.children) {
    if (!(light instanceof T.Light)) continue
    const clone = light.clone()
    if (clone instanceof T.DirectionalLight) clone.shadow.needsUpdate = true
    outgoing.add(clone)
    lights.push({ light, clone })
  }
  outgoing.add(previous.root)
  previous.labels.forEach((l) => l.dispose())
  if ('detach' in previous) previous.detach()
  const source = camera.clone()
  const size = renderer.getDrawingBufferSize(new T.Vector2())
  const texture = new T.FramebufferTexture(size.x, size.y)
  const material = new T.ShaderMaterial({
    uniforms: { image: { value: texture } },
    vertexShader: 'varying vec2 v; void main(){ v=uv; gl_Position=vec4(position.xy,0.,1.); }',
    fragmentShader:
      'varying vec2 v; uniform sampler2D image; void main(){ gl_FragColor=texture2D(image,v); }',
    transparent: true,
    blending: T.CustomBlending,
    blendSrc: T.ConstantAlphaFactor,
    blendDst: T.OneMinusConstantAlphaFactor,
    depthTest: false,
    depthWrite: false,
  })
  const quad = new T.Mesh(new T.PlaneGeometry(2, 2), material)
  quad.frustumCulled = false
  const screen = new T.Scene()
  screen.add(quad)
  const ortho = new T.Camera()
  function draw(progress: number) {
    const weight = 1 - T.MathUtils.smoothstep(progress, 0.33, 0.6)
    if (weight > 0) {
      outgoing.environmentIntensity = scene.environmentIntensity
      for (const { light, clone } of lights) clone.intensity = light.intensity
      source.copy(camera)
      source.position.sub(frame.target).divideScalar(frame.ratio).add(frame.source)
      if (source instanceof T.OrthographicCamera) {
        source.left /= frame.ratio
        source.right /= frame.ratio
        source.top /= frame.ratio
        source.bottom /= frame.ratio
      }
      // The outgoing rack and incoming board have different world scales.
      if (source instanceof T.PerspectiveCamera || source instanceof T.OrthographicCamera)
        fitDepth(source, previous.grid)
      renderer.render(outgoing, source)
      if (weight === 1) return
      renderer.getDrawingBufferSize(size)
      if (texture.image.width !== size.x || texture.image.height !== size.y) {
        texture.dispose()
        texture.image.width = size.x
        texture.image.height = size.y
        texture.needsUpdate = true
      }
      renderer.copyFramebufferToTexture(texture)
    }
    renderer.render(scene, camera)
    if (weight > 0) {
      material.blendAlpha = weight
      renderer.autoClear = false
      try {
        renderer.render(screen, ortho)
      } finally {
        renderer.autoClear = true
      }
    }
  }
  function dispose() {
    previous.dispose()
    for (const light of outgoing.children) if (light instanceof T.Light) light.dispose()
    quad.geometry.dispose()
    material.dispose()
    texture.dispose()
  }
  return { draw, dispose }
}
