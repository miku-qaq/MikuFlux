import * as T from 'three'
import type { Num } from '../types'
import type { Point } from './geometry'

const profile = {
  pcie: { color: [0.29, 0.6, 1], scale: 32_000, width: 0.275 },
  nv: { color: [0.67, 0.497, 1], scale: 100_000, width: 0.482 },
  net: { color: [1, 0.69, 0.275], scale: 12_500, width: 0.237 },
}

const fragmentShader = /* glsl */ `
  varying vec2 st;
  uniform vec3 tint;
  uniform float gain, glow;
  uniform vec2 phase, traffic;
  void main(){
    vec2 q=vec2(st.x,st.y*2.-1.);
    float band=abs(q.y);
    bool forward=q.y>0.;
    float density=forward?traffic.x:traffic.y;
    float u=forward?st.x:1.-st.x;
    float d=abs(band-.295);
    float aa=clamp(fwidth(q.y)*.46,.01,.17);
    float line=1.-smoothstep(.077-aa,.077+aa,d);
    float tube=1.-smoothstep(.146-aa,.146+aa,d);
    float base=tube*(.19+.20*density)+line*(.25+.34*density);
    float head=fract((forward?phase.x:phase.y)-u*(1.1+1.53*density));
    float tail=exp(-head*7.);
    float pulse=(1.-smoothstep(.05,.113,head))*(1.-smoothstep(.06,.195,d));
    float k=step(.0001,density);
    vec3 trough=mix(vec3(.15,.21,.26),tint,.09+.84*k);
    vec3 beam=mix(tint,vec3(.94,.965,1.),.66);
    vec3 lit=trough*base + k*(beam*(line*tail*.44+pulse*.63)+
       glow*tint*exp(-d*d*16.)*(.10+.35*tail+.19*density));
    float taper=.69+.31*sin(3.14159*st.x);
    gl_FragColor=vec4(lit, taper*gain*.92);
  }
`

// Two independent lanes on one curved ribbon. The centerline has physical
// depth for picking; its width and additive tails are expressed in world units.
export function flow(a: Point, b: Point, type: keyof typeof profile, startY = 0.42, endY = 0.42) {
  const { width, scale, color } = profile[type]
  const across = new T.Vector3(a.z - b.z, 0, b.x - a.x).normalize()
  const distance = Math.hypot(a.x - b.x, a.z - b.z)
  const geometry = new T.BufferGeometry()
  const pos: number[] = [],
    uv: number[] = [],
    indices: number[] = []
  const start = new T.Vector3(a.x, startY, a.z),
    end = new T.Vector3(b.x, endY, b.z)
  const path = new T.CubicBezierCurve3(
    start,
    start
      .clone()
      .lerp(end, 0.21)
      .addScaledVector(T.Object3D.DEFAULT_UP, type === 'nv' ? 0.3 : 0.11),
    start
      .clone()
      .lerp(end, 0.79)
      .addScaledVector(T.Object3D.DEFAULT_UP, type === 'nv' ? 0.3 : 0.11),
    end,
  )
  for (let i = 0; i <= 20; i++) {
    const f = i / 20
    const p = path.getPointAt(f)
    for (const sign of [-1, 1]) {
      const v = p.clone().addScaledVector(across, sign * width)
      pos.push(v.x, v.y, v.z)
      uv.push(f, sign > 0 ? 1 : 0)
    }
    if (i > 0) {
      const n = 2 * i
      indices.push(n - 2, n - 1, n, n, n - 1, n + 1)
    }
  }
  geometry.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geometry.setIndex(indices)
  const uniforms = {
    tint: { value: new T.Vector3(...color) },
    gain: { value: 1 },
    glow: { value: 1 },
    phase: { value: new T.Vector2(0.25, 0.5) },
    traffic: { value: new T.Vector2(0, 0) },
  }
  const mat = new T.ShaderMaterial({
    uniforms,
    vertexShader: `varying vec2 st; void main(){ st=uv;
      gl_Position=projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
    fragmentShader,
    transparent: true,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.DoubleSide,
    forceSinglePass: true,
  })
  const mesh = new T.Mesh(geometry, mat)
  const scaleRate = (val: Num | undefined) =>
    val !== null && val !== undefined && val > 0 ? Math.sqrt(Math.min(1, val / scale)) : 0
  function update(forward: Num | undefined, reverse: Num | undefined, dt: number, glow: boolean, gain = 1) {
    const f = scaleRate(forward),
      r = scaleRate(reverse)
    uniforms.gain.value = gain
    uniforms.glow.value = Number(glow)
    uniforms.traffic.value.set(f, r)
    const p = uniforms.phase.value
    const step = dt / Math.max(0.94, distance * 0.73)
    p.set((p.x + step * (0.43 + 2.35 * f)) % 1, (p.y + step * (0.43 + 2.35 * r)) % 1)
  }
  return { mesh, update }
}

export function bridge(a: Point, b: Point) {
  const dx = b.x - a.x,
    dz = b.z - a.z
  const inset = 0.965 / Math.max(Math.abs(dx) / 1.708, Math.abs(dz) / 1.425)
  return flow(
    { x: a.x + dx * inset, z: a.z + dz * inset },
    { x: b.x - dx * inset, z: b.z - dz * inset },
    'nv',
  )
}
