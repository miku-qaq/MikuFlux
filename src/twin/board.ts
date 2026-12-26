import * as T from 'three'
import { Components, Parts, plane, solid, canvasTexture, type Point, layout } from './geometry'

type Layout = ReturnType<typeof layout>

function solderMask({ width: w, depth: d, slots }: Layout) {
  const sx = Math.min(224, 3072 / w, 3072 / d)
  return canvasTexture(Math.round(w * sx), Math.round(d * sx), (ctx) => {
    ctx.scale(sx, sx)
    ctx.translate(w / 2, d / 2)
    ctx.fillStyle = '#0a191f'
    ctx.fillRect(-w / 2, -d / 2, w, d)
    // Deterministic escape traces. The solder mask is a diagrammatic texture,
    // independent of the measured directional flow ribbons above it.
    function via(x: number, y: number, r: number) {
      ctx.fillStyle = '#726c53'
      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#12252b'
      ctx.beginPath()
      ctx.arc(x, y, r * 0.53, 0, Math.PI * 2)
      ctx.fill()
    }
    function traces(x: number, z: number, angle: number, n: number, pitch: number, span: number) {
      ctx.save()
      ctx.translate(x, z)
      ctx.rotate(angle)
      ctx.lineJoin = 'round'
      for (let i = 0; i < n; i++) {
        const u = i * pitch
        const end = span - (i % 4) * 0.035
        ctx.lineWidth = i % 5 === 0 ? 0.014 : 0.01
        ctx.strokeStyle = i % 6 === 0 ? '#58625e' : i % 3 === 0 ? '#39505a' : '#28444c'
        ctx.beginPath()
        ctx.moveTo(-0.38, u)
        ctx.lineTo(0.11 + u * 0.414, u)
        ctx.lineTo(0.21 + u * 0.414, u - 0.1)
        ctx.lineTo(Math.max(end - 0.106, 0.219 + u * 0.414), u - 0.1)
        ctx.lineTo(end - 0.036, u - 0.17)
        ctx.lineTo(end + 0.19, u - 0.17)
        ctx.stroke()
        if (i % 3 === 1) via(end + 0.19, u - 0.17, 0.022)
      }
      ctx.restore()
    }
    for (const { x, z } of slots) {
      for (const sign of [-1, 1]) {
        const a = sign > 0 ? 0 : Math.PI
        traces(x - sign * 0.99, z + sign * 1.648, a, 7, 0.032, 1.58)
        traces(x + sign * 2.036, z + sign * 0.92, a - Math.PI / 2, 8, 0.035, 1.63)
        for (let j = 0; j < 2; j++) {
          traces(x + sign * (0.46 + j * 0.71), z + sign * 1.27, a + Math.PI / 2, 10, 0.035, 0.449)
          traces(x + sign * 1.53, z - sign * (0.09 + j * 0.93), a, 9, 0.033, 0.421)
          for (let k = 0; k < 9; k++) {
            via(x + sign * (1.09 + 0.069 * k), z + sign * (1.733 + 0.064 * j), 0.024)
            via(x + sign * (2.232 + 0.051 * j), z + sign * (0.762 + 0.072 * k), 0.021)
          }
        }
      }
      ctx.fillStyle = '#060c10'
      ctx.shadowBlur = 0.247 * sx
      ctx.shadowColor = '#030507'
      ctx.beginPath()
      ctx.roundRect(x - 1.83, z - 1.52, 3.66, 3.04, 0.155)
      ctx.fill()
      ctx.shadowBlur = 0
      ctx.strokeStyle = '#2a4146'
      ctx.lineWidth = 0.013
      ctx.beginPath()
      ctx.roundRect(x - 1.855, z - 1.558, 3.71, 3.116, 0.165)
      ctx.stroke()
    }
    for (const sign of [-1, 1]) {
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = '#2e484d'
        ctx.fillRect(-w / 2 + 0.6, sign * (d / 2 - 0.3 - 0.049 * i), w - 1.2, 0.012)
        ctx.fillRect(sign * (w / 2 - 0.3 - 0.049 * i), -d / 2 + 0.56, 0.012, d - 1.12)
      }
    }
    ctx.fillStyle = '#0a191f'
    ctx.fillRect(-w / 2 + 0.63, d / 2 - 0.46, 1.17, 0.29)
    ctx.fillStyle = '#acbbc4'
    ctx.font = 'bold .135px monospace'
    ctx.fillText('MIKUFLUX', -w / 2 + 0.72, d / 2 - 0.253)
  })
}

function shadow(width: number, depth: number) {
  const map = canvasTexture(256, 256, (ctx) => {
    for (let i = 0; i < 24; i++) {
      const inset = 4 + i * 1.46
      ctx.fillStyle = 'rgba(255,255,255,.057)'
      ctx.beginPath()
      ctx.roundRect(inset, inset, 256 - inset * 2, 256 - inset * 2, 33 - i)
      ctx.fill()
    }
  })
  const material = new T.MeshBasicMaterial({ map, color: 0x000000, transparent: true, depthWrite: false })
  const soft = { value: false }
  // Dark surroundings use the original contact mask. The white surface
  // needs a longer penumbra with a continuous, low-contrast falloff.
  material.onBeforeCompile = (shader) => {
    shader.uniforms.softShadow = soft
    shader.fragmentShader =
      'uniform bool softShadow;\n' +
      shader.fragmentShader.replace(
        '#include <map_fragment>',
        `
        #include <map_fragment>
        if (softShadow) {
          vec2 q = abs(vMapUv - .5) - vec2(.204, .196);
          float d = max(0., length(max(q, vec2(0.))) - .074);
          float contact = .56 * exp(-d*d*102.) + .44 * exp(-d*d*428.);
          diffuseColor.a = opacity * contact * (1. - smoothstep(.16, .211, d));
        }
      `,
      )
  }
  return { mesh: plane(width * 1.26, depth * 1.26, -0.63, material), soft }
}

// CPU and network interface icons are schematic; no paths to them are inferred
// from PCIe counters. For odd rows, the CPU sits in the central column gap.
export function board(grid: Layout) {
  const { width: w, depth: d, slots } = grid
  const base = new T.Group(),
    parts = new Parts(),
    metal = new Parts(),
    c = new Components()
  parts
    .plate(0, 0, -0.46, w - 0.24, d - 0.24, 0.235, '#121a24', 0.38, 0.055)
    .plate(0, 0, -0.205, w, d, 0.132, '#283441', 0.355, 0.035)
    .plate(0, 0, -0.06, w - 0.085, d - 0.085, 0.06, '#16242a', 0.34)
  metal
    .plate(0, 0, -0.273, w - 0.09, d - 0.09, 0.059, '#69727f', 0.37)
    .plate(0, 0, -0.092, w, d, 0.037, '#7d8f9b', 0.355)
  const sockets: Point[] = []
  for (const { x, z } of slots) {
    const outward = x >= 0 ? 1 : -1
    const px = x + 2.15 * outward
    const pz = z + (Math.abs(x) + 3 < w * 0.5 ? 0.688 : 0)
    sockets.push({ x: px, z: pz })
    parts.plate(px, pz, 0.008, 0.16, 1.17, 0.122, '#0e161e')
    metal.plate(px, pz, 0.13, 0.11, 0.95, 0.022, '#5f6a78')
    for (let i = 0; i < 18; i++) {
      c.add(px, pz + (i - 8.5) * 0.047, 0.151, 0.092, 0.021, 0.013, '#b0925a')
    }
    for (const sign of [-1, 1]) {
      for (let i = 0; i < 4; i++) {
        c.add(x + sign * 1.981, z + 0.79 + i * 0.132, 0.005, 0.198, 0.079, 0.057, '#171b22')
        c.add(x + sign * 1.981, z - 0.79 - i * 0.132, 0.005, 0.198, 0.079, 0.057, '#151c23')
        c.add(x + sign * 1.899, z + 0.79 + i * 0.132, 0.06, 0.029, 0.079, 0.009, '#abb1be')
        c.add(x + sign * 2.057, z - 0.79 - i * 0.132, 0.06, 0.029, 0.079, 0.009, '#99a6ad')
      }
    }
    for (let i = 0; i < 7; i++) {
      const u = x + (i - 3) * 0.165,
        v = z + (z >= 0 ? 1 : -1) * 1.717
      c.add(u, v, 0.004, 0.11, 0.16, 0.063, '#090f15')
      c.add(u, v, 0.065, 0.113, 0.092, 0.014, '#657482')
    }
  }
  for (const xdir of [-1, 1])
    for (const zdir of [-1, 1]) {
      const x = xdir * (w / 2 - 0.426),
        z = zdir * (d / 2 - 0.426)
      parts.plate(x, z, 0.003, 0.312, 0.312, 0.032, '#10151a', 0.09)
      metal.plate(x, z, 0.028, 0.243, 0.243, 0.046, '#7a8790', 0.072)
      parts.plate(x, z, 0.074, 0.121, 0.121, 0.009, '#1b2830', 0.033)
    }
  // Banks of exposed board-edge contacts between the layers of the base.
  for (const sign of [-1, 1]) {
    for (let i = 0; i < w * 0.65; i++) {
      const x = (i - Math.floor(w * 0.65) / 2) * 1.26
      for (let j = -4; j <= 4; j++) {
        c.add(x + j * 0.089, sign * (d / 2 - 0.037), -0.205, 0.049, 0.088, 0.109, '#646e76')
      }
    }
  }
  const circuit = plane(
    w - 0.185,
    d - 0.185,
    0.001,
    new T.MeshStandardMaterial({
      map: solderMask(grid),
      roughness: 0.89,
      metalness: 0.075,
      alphaTest: 0.5,
    }),
  )
  // Mask overhanging printed corners to reveal the beveled base.
  const canvas = circuit.material.map!.image as HTMLCanvasElement
  const ctx = canvas.getContext('2d')!
  ctx.resetTransform()
  ctx.globalCompositeOperation = 'destination-in'
  ctx.beginPath()
  const a = canvas.width,
    b = canvas.height,
    r = (0.355 * a) / w
  ctx.moveTo(r, 0)
  for (const [u, v] of [
    [a - r, 0],
    [a, r],
    [a, b - r],
    [a - r, b],
    [r, b],
    [0, b - r],
    [0, r],
  ])
    ctx.lineTo(u, v)
  ctx.closePath()
  ctx.fill()
  circuit.material.onBeforeCompile = (shader) => {
    // Preserve the faint exposed traces while suppressing the broad white
    // reflection from the matte solder mask. Darken the contact areas.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `
      float pad = dot(diffuseColor.rgb,vec3(.4,.4,.2));
      outgoingLight *= vec3(.69,.90,.93)*(.44+smoothstep(.0,.033,pad)*1.15);
      #include <opaque_fragment>
    `,
    )
  }
  circuit.receiveShadow = true
  const label = (text: string, x: number, z: number, size: number) => {
    const map = canvasTexture(128, 64, (ctx) => {
      ctx.fillStyle = '#121923'
      ctx.font = 'bold 44px monospace'
      ctx.textAlign = 'center'
      ctx.fillText(text, 64, 47)
    })
    const m = plane(size, size * 0.5, 0.24, new T.MeshBasicMaterial({ map, transparent: true }))
    m.position.set(x, 0.24, z)
    base.add(m)
  }
  if (grid.cols > 1 || grid.rows > 1) {
    const x = grid.cols % 2 === 0 ? 0 : -2.3
    const z = grid.rows % 2 === 0 ? 0 : -1
    if (!slots.some((p) => Math.abs(p.x - x) < 1.92 && Math.abs(p.z - z) < 1.69)) {
      parts.plate(x, z, 0.005, 0.9, 0.78, 0.11, '#10151a')
      metal.plate(x, z, 0.11, 0.788, 0.707, 0.129, '#8997a4', 0.084, 0.036)
      label('CPU', x, z, 0.632)
    }
  }
  const nic = { x: grid.cols % 2 === 0 ? 0 : w / 2 - 0.52, z: d / 2 - 0.43 }
  parts.plate(nic.x, nic.z, 0.01, 0.663, 0.459, 0.1, '#0a1115')
  metal.plate(nic.x, nic.z, 0.104, 0.59, 0.372, 0.134, '#788896')
  label('NIC', nic.x, nic.z, 0.45)
  const contact = shadow(w, d)
  base.add(contact.mesh, solid(parts.geometry()), solid(metal.geometry(), true), c.mesh(), circuit)
  return { base, sockets, contact, nic }
}

export function rack() {
  const root = new T.Group(),
    chassis = new Parts(),
    metal = new Parts(),
    slats = new Components()
  chassis
    .plate(0, 0, 0.02, 3.98, 2.38, 0.74, '#17212d', 0.158, 0.038)
    .plate(0, 0, 0.8, 3.92, 2.32, 0.089, '#111921', 0.17)
    .plate(0, 0, 0.907, 3.51, 2.01, 0.07, '#0c141a', 0.105)
  metal
    .plate(0, 0, 0.738, 4, 2.39, 0.071, '#8393a3', 0.17)
    .plate(0, 0, 0.877, 3.62, 2.109, 0.038, '#667582', 0.142)
  for (let i = 0; i < 47; i++) slats.add((i - 23) * 0.073, 1.19, 0.124, 0.037, 0.035, 0.5, '#080e14')
  const pick = new T.Mesh(new T.BoxGeometry(4, 1, 2.38))
  pick.position.y = 0.52
  pick.visible = false
  const contact = shadow(4, 2.38)
  root.add(contact.mesh, solid(chassis.geometry()), solid(metal.geometry(), true), slats.mesh(), pick)
  return { root, pick, contact }
}
