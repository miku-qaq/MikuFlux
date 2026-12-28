import * as T from 'three'
import { activity, advancePhase } from './activity.ts'
import { Parts, Components, solid, plane, canvasTexture } from './geometry.ts'
import type { GPU, RenderSettings, PhaseMark } from '../types'
import { studio, type Surface } from './palette.ts'

// Presentation profiles, not a statement about an individual board's BOM.
// In particular, A10, A40 and A6000 must not match the A100 family.
type Card = Pick<GPU, 'name' | 'vendor'>
type Variant = 'hbm' | 'workstation' | 'graphics' | 'generic'
export function packageVariant(gpu: Card): Variant {
  const name = gpu.name.toUpperCase()
  if (
    !/\bGDDR\d/.test(name) &&
    ((gpu.vendor === 'Ascend' && /(?:ASCEND\s*|\b)910[A-Z]?\d*\b/.test(name)) ||
      /\b(?:[APV]100|V100S|A800|A30|H[128]00|G?B[23]00|GH[12]00|HBM\d*E?|SXM\d*)\b/.test(name))
  )
    return 'hbm'
  if (/\b(?:QUADRO|RTX\s+(?:A\d{4}|PRO|[1-8]000)|A[14]0G?|L40S?)\b/.test(name)) return 'workstation'
  if (/\b(?:GEFORCE|RTX|GTX)\b/.test(name)) return 'graphics'
  return 'generic'
}

export const isHBM = (gpu: Card) => packageVariant(gpu) === 'hbm'

// The short engraving only contains a product token present in the sample.
// It never uses the GPU UUID, PCI path or a guessed memory specification.
export function productMark(gpu: Card) {
  const token = gpu.name
    .toUpperCase()
    .match(
      /\b(?:(?:RTX|GTX)\s+(?:PRO\s+)?A?\d{4}(?:\s*TI)?(?:\s*SUPER)?|(?:ASCEND\s*)?[39]10[A-Z]?\d*|G?[HB]\d{2,3}|[AVPTL]\d{1,3}[SG]?)\b/,
    )
  return token?.[0].replace(/\s+/g, ' ') ?? (gpu.vendor === 'Ascend' ? 'NPU' : 'GPU')
}

export function buildPackage(profile: boolean | Variant) {
  const variant = typeof profile === 'boolean' ? (profile ? 'hbm' : 'generic') : profile
  const hbm = variant === 'hbm'
  const workstation = variant === 'workstation'
  const graphics = variant === 'graphics'
  const trim = hbm ? '#6a999f' : workstation ? '#c39e68' : graphics ? '#91a0ba' : '#788a98'
  const carrier = hbm ? '#173637' : workstation ? '#202b39' : '#172c34'
  const silicon = new Parts(),
    hardware = new Parts(),
    components = new Components()
  silicon
    .plate(0, 0, 0.035, 3.55, 2.96, 0.105, '#0b1119', 0.18)
    .plate(0, 0, 0.15, 3.47, 2.84, 0.088, carrier, 0.16)
    .plate(0, 0, 0.256, 3.37, 2.79, 0.072, '#0c131c', 0.15)
    .plate(0, 0, 0.336, 3.085, 2.495, 0.061, '#15242b', 0.115)
    .plate(0, 0, 0.397, 3.045, 2.455, 0.012, carrier, 0.09)
  hardware
    .plate(0, 0, 0.135, 3.52, 2.93, 0.021, '#7b8792', 0.18)
    .plate(0, 0, 0.235, 3.44, 2.87, 0.028, trim, 0.165)
    .plate(0, 0, 0.302, 3.35, 2.78, 0.083, workstation ? '#68798c' : '#9eabba', 0.158, 0.032)
    .plate(0, 0, 0.382, 3.17, 2.59, 0.012, '#465363', 0.128)
  const dw = hbm ? 1.855 : 1.72,
    dd = hbm ? 1.845 : 1.38
  hardware
    .plate(0, 0, 0.41, dw + 0.156, dd + 0.156, 0.055, '#687b89', 0.055)
    .plate(0, 0, 0.5, dw + 0.05, dd + 0.05, 0.048, '#9cadbd', 0.045)
  silicon
    .plate(0, 0, 0.458, dw + 0.096, dd + 0.096, 0.061, '#192d39')
    .plate(0, 0, 0.544, dw + 0.022, dd + 0.022, 0.019, '#0a2328', 0.03)
  const banks: { x: number; z: number; w: number; d: number }[] = []
  // Open cold-plate rails leave both telemetry surfaces unobstructed.
  // The two banks of edge fins and keyed connector are schematic. Their
  // count is decorative and is independent of capacity and PCIe lane count.
  const rail = hbm ? 1.588 : 1.548
  const span = hbm ? 0.186 : 0.284
  const fins = workstation ? 21 : hbm ? 17 : 15
  for (const sign of [-1, 1]) {
    const x = sign * rail
    silicon.plate(x, 0, 0.384, span + 0.037, 2.21, 0.058, '#101b26', 0.04)
    hardware.plate(x, 0, 0.438, span, 2.15, 0.034, trim, 0.036)
    silicon.plate(x, 0, 0.469, span - 0.034, 2.078, 0.021, '#0d141c', 0.02)
    for (let i = 0; i < fins; i++) {
      const z = (i - (fins - 1) / 2) * (2.032 / fins)
      const height = graphics ? 0.052 + 0.021 * Math.cos(0.9 * i) : hbm ? 0.038 : 0.059
      components.add(x, z, 0.488, span - 0.026, 1.01 / fins, height, '#778896')
    }
    for (let i = 0; i < 3; i++) {
      const z = (i - 1) * 0.738
      hardware.plate(sign * 1.717, z, 0.109, 0.108, 0.513, 0.202, '#526775', 0.028)
      silicon.plate(sign * 1.723, z, 0.308, 0.087, 0.439, 0.017, '#17212b', 0.014)
    }
    for (let i = 0; i < (hbm ? 3 : 4); i++) {
      banks.push(
        hbm
          ? { x: sign * 1.258, z: (i - 1) * 0.661, w: 0.385, d: 0.568 }
          : { x: sign * 1.185, z: (i - 1.5) * 0.44, w: 0.328, d: 0.348 },
      )
      if (!hbm) banks.push({ x: (i - 1.5) * 0.44, z: sign * 0.965, w: 0.348, d: 0.25 })
    }
    for (const sx of [-1, 1]) {
      const x = sx * 1.565,
        z = sign * 1.267
      silicon.plate(x, z, 0.383, 0.168, 0.168, 0.014, '#0c1113', 0.049)
      hardware.plate(x, z, 0.394, 0.126, 0.126, 0.034, '#8a96a4', 0.036)
      components.add(x, z, 0.428, 0.08, 0.018, 0.003, '#131920')
      components.add(x, z, 0.428, 0.018, 0.065, 0.003, '#131920')
    }
    for (let i = 0; i < 32; i++) {
      const f = i - 15.5
      if (i !== 7 && i !== 8) components.add(f * 0.088, sign * 1.427, 0.164, 0.053, 0.049, 0.068, '#c09959')
      if (sign > 0 && Math.abs(f) < 10) continue
      components.add(f * 0.089, sign * 1.152, 0.409, 0.048, 0.082, 0.033, i % 5 === 0 ? '#314048' : '#9fabb6')
      if (hbm || Math.abs(f) > 10)
        components.add(f * 0.089, sign * 1.072, 0.41, 0.018, 0.071, 0.004, '#796a54')
    }
    for (let i = 0; i < 22; i++) {
      if (sign > 0 && Math.abs(i - 10.5) < 8) continue
      components.add(
        (i - 10.5) * 0.118,
        sign * 1.317,
        0.385,
        0.077,
        0.024,
        0.004,
        i % 4 ? '#7d8a93' : '#364149',
      )
    }
  }
  hardware.plate(0, 1.261, 0.384, 1.692, 0.266, 0.063, trim, 0.049)
  silicon.plate(0, 1.261, 0.441, 1.563, 0.228, 0.016, '#111b25', 0.034)
  const surfaces = new T.BufferGeometry()
  const vertices: number[] = [],
    uvs: number[] = []
  for (const { x, z, w, d } of banks) {
    silicon.plate(x, z, 0.409, w + 0.053, d + 0.061, 0.084, '#1c2839', 0.028)
    hardware.plate(x, z, 0.487, w + 0.024, d + 0.032, 0.018, '#607594', 0.015)
    for (const [u, v] of [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 0],
      [1, 1],
      [0, 1],
    ]) {
      vertices.push(x + (u - 0.5) * w, 0.506, z + (0.5 - v) * d)
      uvs.push(u, v)
    }
  }
  surfaces.setAttribute('position', new T.Float32BufferAttribute(vertices, 3))
  surfaces.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2))
  return {
    variant,
    silicon: silicon.geometry(),
    hardware: hardware.geometry(),
    components: components.mesh(),
    surfaces,
    dw,
    dd,
  }
}

export function gpuPackage(parts: ReturnType<typeof buildPackage>, id: number) {
  const root = new T.Group()
  const metal = solid(parts.hardware, true),
    chip = solid(parts.silicon)
  const detail = parts.components.clone()
  const text = canvasTexture(320, 48, () => {})
  const legend = plane(
    1.46,
    0.213,
    0.46,
    new T.MeshBasicMaterial({
      transparent: true,
      map: text,
      depthWrite: false,
    }),
  )
  legend.position.z = 1.261
  let title: string | undefined
  const die = activity('die', id),
    memory = activity('memory', id),
    halo = activity('halo', id)
  halo.uniforms.dieSize.value.set(parts.dw, parts.dd)
  const glow = plane(parts.dw * 2.12, parts.dd * 2.12, 0.57, halo)
  const indicator = new T.Mesh(new T.BoxGeometry(0.81, 0.038, 0.04), new T.MeshBasicMaterial())
  indicator.position.set(0, 0.264, 1.432)
  const highlight = new T.Mesh(new T.BoxGeometry(0.038, 0.013, 0.325), indicator.material)
  highlight.position.set(1.725, 0.332, 0.0)
  const edge = plane(
    3.735,
    3.14,
    0.023,
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        gain: { value: 1 },
        peer: { value: 0 },
        progress: { value: -1 },
        accent: { value: new T.Vector3() },
      },
      vertexShader: `varying vec2 st; void main(){st=uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);}`,
      fragmentShader: `varying vec2 st; uniform float gain,peer,progress; uniform vec3 accent;
      void main(){
        vec2 a=abs(st-.5)*vec2(3.735,3.14);
        float d=max(max(a.x-1.838,a.y-1.54),a.x+a.y-3.16);
        float aa=max(.006,fwidth(d)*.6);
        float weight=progress>=0. ? .032 : .014+.004*peer;
        float k=1.-smoothstep(weight-aa,weight+aa,abs(d));
        // Fixed corner marks, never a path between cards or a signal.
        float corners=smoothstep(2.79,2.85,a.x+a.y);
        if(progress>=0.) {
          // A clockwise time indicator around the package, isolated from die and I/O shaders.
          vec2 p=st-.5;
          float turn=fract(atan(p.x,p.y+1e-6)/6.2831853+1.);
          float lit=1.-step(progress,turn);
          float tip=1.-smoothstep(.002,.028,abs(turn-progress));
          gl_FragColor=vec4(mix(accent,vec3(1.),tip), k*(.21+.79*max(lit,tip)));
        } else {
          gl_FragColor=vec4(mix(vec3(.31,.88,.83),vec3(.76,.821,.875),peer),
            k*gain*mix(1.,corners,peer));
        }
      }`,
    }),
  )
  root.add(
    metal,
    chip,
    legend,
    detail,
    indicator,
    highlight,
    edge,
    plane(parts.dw, parts.dd, 0.565, die),
    new T.Mesh(parts.surfaces, memory),
    glow,
  )
  const pick = new T.Mesh(new T.BoxGeometry(3.55, 0.6, 2.96))
  pick.visible = false
  pick.position.y = 0.3
  root.add(pick)
  function update(
    gpu: GPU,
    selected: boolean,
    hovered: boolean,
    focused: boolean,
    detailLevel: boolean,
    settings: RenderSettings,
    theme: Surface,
    time: number,
    dt: number,
    blend: number,
    peer = false,
    mark?: PhaseMark,
  ) {
    const palette = studio[theme]
    if (gpu.name !== title) {
      title = gpu.name
      const ctx = (text.image as HTMLCanvasElement).getContext('2d')!
      ctx.clearRect(0, 0, 320, 48)
      ctx.fillStyle = '#dce4e9'
      ctx.font = 'bold 36px monospace'
      ctx.textAlign = 'center'
      ctx.fillText(productMark(gpu), 160, 37, 308)
      text.needsUpdate = true
    }
    const dim = focused && !selected
    const gain = dim ? 0.48 : hovered ? 1.12 : 1
    legend.material.opacity = dim ? 0.46 : 0.94
    const util = gpu.util === null ? -1 : T.MathUtils.clamp(gpu.util * 0.01, 0, 1)
    const fill =
      gpu.memUsed !== null && gpu.memTotal ? T.MathUtils.clamp(gpu.memUsed / gpu.memTotal, 0, 1) : -1
    for (const mat of [die, memory, halo]) {
      const u = mat.uniforms,
        next = mat === memory ? fill : util
      u.rate.value = u.rate.value < 0 || next <= 0 ? next : T.MathUtils.lerp(u.rate.value, next, blend)
      u.t.value = time
      u.gain.value = next < 0 ? gain * palette.missingGain : gain
      u.glow.value = settings.glow ? 1 : 0
    }
    const memBusy = gpu.memUtil == null ? 0 : T.MathUtils.clamp(gpu.memUtil / 100, 0, 1)
    const activity = memory.uniforms.memBusy
    activity.value = memBusy > 0 && fill > 0 ? T.MathUtils.lerp(activity.value, Math.sqrt(memBusy), blend) : 0
    advancePhase(die, dt, die.uniforms.rate.value)
    advancePhase(memory, dt, activity.value)
    halo.uniforms.memBusy.value = activity.value
    halo.uniforms.bankPhase.value = memory.uniforms.cycle.value
    glow.visible = settings.glow && (util > 0 || activity.value > 0)
    detail.visible = detailLevel
    metal.material.roughness = palette.roughness
    metal.material.color.setScalar(gain)
    chip.material.color.setScalar(gain)
    indicator.material.color
      .set(util < 0 ? '#677180' : fill > 0.94 ? '#ffb86b' : util === 0 ? '#30625f' : '#5ae9d0')
      .multiplyScalar(gain)
    edge.visible = selected || hovered || peer
    edge.position.y = mark ? 0.31 : peer ? 0.146 : 0.023
    const u = edge.material.uniforms
    u.progress.value = mark?.progress ?? -1
    if (mark) {
      if (mark.phase === 'Forward') u.accent.value.set(0.18, 0.98, 0.84)
      else if (mark.phase === 'Backward') u.accent.value.set(0.36, 0.65, 1)
      else u.accent.value.set(0.77, 0.52, 1)
    }
    edge.material.uniforms.peer.value = Number(peer)
    edge.material.uniforms.gain.value = selected ? 0.91 : peer ? (hovered ? 1 : 0.64) : 0.49
  }
  return { root, pick, update }
}
