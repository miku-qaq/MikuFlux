import * as T from 'three'
import { Parts, plane, solid, type Point } from './geometry'
import { flow } from './flow'
import { shadow } from './board'
import { studio, type Surface } from './palette'

// A fading, perspective-correct scale reference. No animated background.
export function referencePlane(width: number, depth: number) {
  const mat = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { light: { value: 0 } },
    vertexShader: `varying vec2 pt, pos; void main(){
      pt = uv - 0.5; pos = position.xy;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
    }`,
    fragmentShader: `varying vec2 pt, pos; uniform float light;
    void main() {
      vec2 d = abs(fract(pos / 0.59 + 0.5) - 0.5) / max(fwidth(pos / 0.59),vec2(0.001));
      float dotMark = 1. - smoothstep(0.48, 1.23, length(d));
      float edge = 1. - smoothstep(0.21, 0.49, length(pt));
      float fade = 1. - smoothstep(0.08,0.24,length(fwidth(pos)));
      vec3 tone = mix(vec3(.43,.67,.75),vec3(.24,.43,.55),light);
      gl_FragColor = vec4(tone, dotMark * fade * edge * .35);
    }`,
  })
  return plane(width * 1.96, depth * 2.15, -0.49, mat)
}

export function makePlinth() {
  const base = new Parts()
    .plate(0, 0, -0.29, 3.85, 3.2, 0.13, '#233545', 0.26, 0.04)
    .plate(0, 0, -0.16, 4.03, 3.38, 0.08, '#334660', 0.27, 0.03)
    .plate(0, 0, -0.025, 4.03, 3.38, 0.095, '#42576a', 0.27, 0.03)
    .plate(0, 0, 0.07, 3.97, 3.32, 0.03, '#1c2d3c', 0.25)
  for (const side of [-1, 1])
    for (let i = 0; i < 12; i++)
      base.plate(1.901 * side, (i - 5.5) * 0.16, 0.102, 0.105, 0.056, 0.012, '#92a8bd', 0.004, 0.002)
  const strip = new Parts().plate(0, 0, -0.08, 4.04, 3.39, 0.055, '#ffffff', 0.27).geometry()
  const face = base.geometry()
  const slice = new Parts().plate(0, 0, 0, 1.74, 0.69, 0.055, '#ffffff', 0.1).geometry()
  return () => {
    const lid = solid(face, true)
    const rim = new T.Mesh(strip, new T.MeshBasicMaterial())
    const contact = shadow(4.05, 3.4)
    contact.mesh.position.y = -0.455
    const stack = new T.Group()
    for (let i = 0; i < 3; i++) {
      const sheet = new T.Mesh(
        slice,
        new T.MeshBasicMaterial({
          color: [0x8274d9, 0xa796f4, 0xc7bafa][i],
          transparent: true,
          opacity: 0.88,
          depthWrite: false,
        }),
      )
      sheet.position.set(0, 0.82 + i * 0.134, -0.76)
      stack.add(sheet)
    }
    const base = new T.Group()
    base.add(lid, rim, contact.mesh, stack)
    const style = (theme: Surface, active: boolean, jobs: number, shadows: boolean) => {
      const palette = studio[theme]
      contact.soft.value = theme === 'light'
      contact.mesh.visible = shadows
      contact.mesh.material.opacity = palette.contact.opacity
      contact.mesh.material.color.setHex(palette.contact.tint)
      rim.material.color.setHex(active ? 0x25e3bf : 0x6485a4)
      lid.material.roughness = palette.roughness
      stack.children.forEach((sheet, i) => (sheet.visible = i < jobs))
    }
    return { base, style }
  }
}

export function hub(root: boolean) {
  const w = root ? 2.65 : 0.48,
    d = root ? 1.11 : 0.48
  const hull = new Parts()
    .plate(0, 0, -0.12, w, d, 0.22, '#284050', 0.16, 0.035)
    .plate(0, 0, 0.105, w, d, 0.046, root ? '#61e5c7' : '#ffb650', 0.16)
    .plate(0, 0, 0.151, w * 0.98, d * 0.97, 0.124, '#203344', 0.15)
  if (root) {
    hull.plate(0, 0, 0.276, 1.93, 0.78, 0.043, '#354b5c', 0.12)
    for (const side of [-1, 1])
      for (let i = -2; i <= 2; i++)
        hull.plate(side * 1.13, i * 0.141, 0.276, 0.1, 0.066, 0.02, '#97b5c9', 0.006)
  } else hull.plate(0, 0, 0.28, 0.26, 0.26, 0.04, '#ffb34a', 0.09)
  return solid(hull.geometry())
}

// A trunk is a static path. Only independent endpoint counters can create
// movement, on their own short connector or a measured NVLink pair.
function cable(curve: T.CubicBezierCurve3, radius: number) {
  return new T.Mesh(
    new T.TubeGeometry(curve, 32, radius, 7, false),
    new T.MeshBasicMaterial({ transparent: true, depthWrite: false }),
  )
}

export function trunk(a: Point, b: Point) {
  const start = new T.Vector3(a.x, 0.095, a.z),
    end = new T.Vector3(b.x, 0.095, b.z)
  const u = start.clone().lerp(end, 0.38)
  const v = start.clone().lerp(end, 0.62)
  u.z = a.z
  v.x = b.x
  v.z = a.z * 0.85 + b.z * 0.15
  return cable(new T.CubicBezierCurve3(start, u, v, end), 0.044)
}

export function peerArc(a: Point, b: Point, nv: boolean) {
  const dx = b.x - a.x,
    dz = b.z - a.z
  const margin = 1 / Math.max(Math.abs(dx) / 1.67, Math.abs(dz) / 1.37)
  const start = new T.Vector3(a.x + dx * margin, 0.52, a.z + dz * margin)
  const end = new T.Vector3(b.x - dx * margin, 0.52, b.z - dz * margin)
  const u = start.clone().lerp(end, 0.28)
  const v = start.clone().lerp(end, 0.72)
  u.y = v.y = Math.min(1.85, 0.93 + start.distanceTo(end) * 0.15)
  const curve = new T.CubicBezierCurve3(start, u, v, end)
  const wire = cable(curve, 0.032)
  const lane = nv ? flow(start, end, 'nv', start.y, end.y, curve) : undefined
  lane?.mesh.material.uniforms.tint.value.set(1, 0.68, 0.24)
  return { wire, lane }
}
