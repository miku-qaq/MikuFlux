import * as T from 'three'
import { Components, Parts, plane, solid, canvasTexture, type Point, layout } from './geometry.ts'

type Layout = ReturnType<typeof layout>

// These are schematic positions, independent of the reported hardware tree.
// On partial last rows keep the NIC in a gap between actual packages.
export function boardPorts({ width, depth, slots, rows, cols }: Layout) {
  const single = slots.length === 1
  const front = slots.length - (rows - 1) * cols
  const center = cols % 2 === 0 ? 0 : -2.3
  const stagger = rows === 2 && front % 2 !== cols % 2
  const cpu = {
    x: single ? width / 2 - 1.1 : center,
    z: single ? -0.64 : stagger ? -0.55 : rows % 2 === 0 ? 0 : -1.3,
  }
  const nic = {
    x: single ? cpu.x : front === 1 ? -2.76 : front % 2 ? -2.3 : 0,
    z: depth / 2 - (single ? 0.61 : 0.466),
  }
  // Preserve array order: a topology-aware layout may have reassigned slots.
  const sockets = slots.map(({ x, z }) => ({
    x: x + (single ? 2.105 : 2.15) * (x >= 0 ? 1 : -1),
    z: z + (!single && Math.abs(x) + 3 < width * 0.5 ? 0.565 : 0),
  }))
  // The front row may be shorter. Fit passive vents to its two margins,
  // not to an inferred count of empty PCI slots.
  const sideSpace = (cols - front) * 2.3
  const vents =
    slots.length && sideSpace >= 2.3
      ? [-1, 1].map((side) => ({
          x: side * (width / 2 - 0.16 - sideSpace / 2),
          z: depth / 2 - 2.1,
          width: Math.min(3.5, sideSpace - 0.96),
          depth: 2.32,
        }))
      : []
  return { single, cpu, nic, sockets, vents }
}

function solderMask(grid: Layout, ports: ReturnType<typeof boardPorts>) {
  const { width: w, depth: d, slots } = grid
  const { single, cpu, nic, sockets } = ports
  const sx = Math.min(224, 3072 / w, 3072 / d)
  return canvasTexture(Math.round(w * sx), Math.round(d * sx), (ctx) => {
    // Match the inset circuit plane. Silkscreen stays attached to the socket
    // even on narrow boards and large textures capped at 3072 pixels.
    ctx.translate(ctx.canvas.width / 2, ctx.canvas.height / 2)
    ctx.scale(ctx.canvas.width / (w - 0.185), ctx.canvas.height / (d - 0.185))
    ctx.fillStyle = '#0e2229'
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
        ctx.lineWidth = i % 5 === 0 ? 0.015 : 0.011
        ctx.strokeStyle = i % 6 === 0 ? '#736b5a' : i % 3 === 0 ? '#436269' : '#32535c'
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
    // Draw the same copper mask regardless of the GPU-to-slot permutation.
    for (const { x, z } of slots.slice().sort((a, b) => a.z - b.z || a.x - b.x)) {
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
    // Plated holes, fanout traces and static silkscreen only. None of the
    // drawn marks encodes a traffic counter or connects a pair of endpoints.
    for (const sign of [-1, 1]) {
      const offset = single ? 0.745 : 0.595
      const a = sign < 0 ? -Math.PI / 2 : Math.PI / 2
      if (single || grid.rows > 1)
        traces(cpu.x + sign * 0.26, cpu.z + sign * offset, a, 13, 0.032, single ? 0.55 : 0.46)
      for (let i = 0; i < 10; i++) via(cpu.x + (i - 4.5) * 0.058, cpu.z + sign * (offset + 0.09), 0.018)
      traces(nic.x + sign * 0.17, nic.z - 0.335, -Math.PI * 0.5, 5, 0.032, 0.455)
    }
    if (single) {
      for (const x of [cpu.x - 0.723, cpu.x + 0.723])
        for (let j = 0; j < 22; j++) via(x, cpu.z + 0.08 * j - 0.77, 0.021)
      for (const sign of [-1, 1]) {
        traces(cpu.x + sign * 0.23, 0.55, -Math.PI / 2, 8, 0.029, 0.38)
      }
    }
    for (const sign of [-1, 1]) {
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = '#2e484d'
        ctx.fillRect(-w / 2 + 0.6, sign * (d / 2 - 0.3 - 0.049 * i), w - 1.2, 0.012)
        ctx.fillRect(sign * (w / 2 - 0.3 - 0.049 * i), -d / 2 + 0.56, 0.012, d - 1.12)
      }
    }
    for (const [i, { x }] of slots.entries()) {
      const sign = x >= 0 ? 1 : -1
      const socket = sockets[i]
      ctx.save()
      ctx.translate(socket.x + sign * 0.215, socket.z)
      ctx.rotate((sign * Math.PI) / 2)
      ctx.fillStyle = '#0a191f'
      ctx.fillRect(-0.293, -0.121, 0.586, 0.242)
      ctx.fillStyle = '#b2c8d5'
      ctx.font = 'bold .152px monospace'
      ctx.textAlign = 'center'
      ctx.fillText('PCIe', 0, 0.056)
      ctx.restore()
    }
    ctx.fillStyle = '#0a191f'
    ctx.fillRect(-w / 2 + 0.63, d / 2 - 0.46, 1.17, 0.29)
    ctx.fillStyle = '#acbbc4'
    ctx.font = 'bold .135px monospace'
    ctx.fillText('MIKUFLUX', -w / 2 + 0.72, d / 2 - 0.253)
    ctx.fillStyle = '#0a191f'
    ctx.fillRect(w / 2 - 1.87, -d / 2 + 0.147, 1.23, 0.265)
    ctx.fillStyle = '#b3c4ca'
    ctx.fillText('LOGICAL', w / 2 - 1.46, -d / 2 + 0.341)
  })
}

export function shadow(width: number, depth: number) {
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

export function board(grid: Layout) {
  const { width: w, depth: d, slots } = grid
  const ports = boardPorts(grid)
  const { cpu, nic, single, sockets, vents } = ports
  const base = new T.Group(),
    parts = new Parts(),
    metal = new Parts(),
    c = new Components()
  parts
    .plate(0, 0, -0.5, w - 0.24, d - 0.24, 0.272, '#15202a', 0.38, 0.054)
    .plate(0, 0, -0.216, w, d, 0.135, '#22303d', 0.355, 0.035)
    .plate(0, 0, -0.06, w - 0.085, d - 0.085, 0.06, '#16242a', 0.34)
  metal
    .plate(0, 0, -0.273, w - 0.09, d - 0.09, 0.061, '#798493', 0.37)
    .plate(0, 0, -0.092, w, d, 0.037, '#7d8f9b', 0.355)
  for (const { x, z, width, depth } of vents) {
    metal.plate(x, z, 0.005, width, depth, 0.039, '#475c68', 0.13)
    parts.plate(x, z, 0.04, width - 0.059, depth - 0.059, 0.033, '#0a141d', 0.117)
    for (const side of [-1, 1]) {
      for (let i = 0; i < 13; i++) {
        const u = x + (side * (width - 0.09)) / 4
        metal.plate(u, z + (i - 6) * 0.151, 0.069, width / 2 - 0.167, 0.061, 0.078, '#384a55', 0.026)
      }
      for (const end of [-1, 1]) {
        const u = x + side * (width / 2 - 0.142),
          v = z + end * (depth / 2 - 0.142)
        metal.plate(u, v, 0.071, 0.113, 0.113, 0.027, '#788b97', 0.035)
        c.add(u, v, 0.096, 0.061, 0.017, 0.009, '#101d24')
      }
    }
  }
  for (const [index, { x, z }] of slots.entries()) {
    const { x: px, z: pz } = sockets[index]
    // Recessed carrier with two pairs of board locks, plus a keyed edge
    // socket. All measured PCIe ribbons terminate at that same socket.
    parts.plate(x, z, 0.004, 3.599, 3.014, 0.032, '#0b1119', 0.16)
    parts.plate(px, pz, 0.006, 0.219, 1.2, 0.121, '#10161b', 0.034)
    metal.plate(px, pz, 0.122, 0.193, 1.068, 0.046, '#677688', 0.026)
    parts.plate(px, pz, 0.164, 0.144, 1.021, 0.019, '#0c141d', 0.019)
    for (let i = 0; i < 20; i++) {
      if (i === 5) continue
      for (const side of [-1, 1]) {
        c.add(px + side * 0.045, pz + (i - 9.5) * 0.048, 0.18, 0.039, 0.024, 0.012, '#d3a561')
      }
    }
    for (const sign of [-1, 1]) {
      metal.plate(px, pz + sign * 0.555, 0.126, 0.209, 0.084, 0.078, '#92a2b0', 0.018)
      for (const side of [-1, 1]) {
        const u = x + side * 1.214,
          v = z + sign * 1.719
        parts.plate(u, v, 0.004, 0.816, 0.169, 0.089, '#172430', 0.039)
        metal.plate(u, v, 0.088, 0.776, 0.147, 0.036, '#758899', 0.033)
        for (let j = 0; j < 7; j++) c.add(u + (j - 3) * 0.093, v, 0.121, 0.047, 0.101, 0.008, '#253543')
      }
      for (let i = 0; i < 4; i++) {
        for (const edge of [-1, 1]) {
          const u = x + sign * 1.981,
            v = z + edge * (0.79 + i * 0.132)
          if (Math.abs(u - cpu.x) < 0.72 && Math.abs(v - cpu.z) < 0.83) continue
          if (Math.abs(u - nic.x) < 0.51 && Math.abs(v - nic.z) < 0.31) continue
          if (Math.abs(u - px) < 0.218 && Math.abs(v - pz) < 0.651) continue
          c.add(u, v, 0.005, 0.198, 0.079, 0.057, '#171b22')
          c.add(u - sign * edge * 0.079, v, 0.06, 0.029, 0.079, 0.009, '#abb1be')
        }
      }
    }
    for (let i = 0; i < 7; i++) {
      const u = x + (i - 3) * 0.165,
        v = z + (z >= 0 ? 1 : -1) * 1.717
      if (Math.abs(u - cpu.x) < 0.65 && Math.abs(v - cpu.z) < 0.72) continue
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
      parts.plate(x, z, 0.073, 0.152, 0.152, 0.025, '#1b2830', 0.037)
      c.add(x, z, 0.096, 0.103, 0.021, 0.008, '#b2c2cb')
    }
  // Banks of exposed board-edge contacts between the layers of the base.
  for (const sign of [-1, 1]) {
    // Vent slots cut into the lower housing, below each long edge.
    for (let i = 0; i < grid.cols; i++) {
      const x = ((i - (grid.cols - 1) / 2) * (w - 0.75)) / grid.cols
      const span = (w - 0.75) / grid.cols - 0.6
      parts.plate(x, sign * (d / 2 - 0.128), -0.445, span, 0.064, 0.158, '#080e14', 0.019)
      for (let j = -9; j <= 9; j++) {
        c.add(x + (j * span) / 20, sign * (d / 2 - 0.098), -0.435, 0.048, 0.049, 0.138, '#556674')
      }
    }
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
      map: solderMask(grid, ports),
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
  // CPU and NIC are aggregate landmarks. The top spreader and retention
  // lugs stay neutral and do not encode measured socket or core counts.
  function mark(text: string, point: Point, height: number, size: number) {
    const map = canvasTexture(192, 96, (ctx) => {
      ctx.fillStyle = '#c7d8e3'
      ctx.font = 'bold 72px monospace'
      ctx.textAlign = 'center'
      ctx.fillText(text, 96, 72)
    })
    const m = plane(
      size,
      size * 0.5,
      height,
      new T.MeshBasicMaterial({ map, transparent: true, depthWrite: false }),
    )
    m.position.set(point.x, height, point.z)
    base.add(m)
  }
  const u = cpu.x,
    v = cpu.z,
    k = single ? 1.25 : 1
  parts
    .plate(u, v, 0.005, 0.96 * k, 1.24 * k, 0.121, '#0c1419', 0.077)
    .plate(u, v, 0.118, 0.906 * k, 1.168 * k, 0.047, '#19605b', 0.069)
    .plate(u, v, 0.158, 0.835 * k, 1.048 * k, 0.083, '#171e29', 0.058)
  metal
    .plate(u, v, 0.234, 0.814 * k, 1.014 * k, 0.146, '#9bafbf', 0.076, 0.029)
    .plate(u, v, 0.376, 0.781 * k, 0.634 * k, 0.034, '#b8c8d4', 0.055)
  parts.plate(u, v, 0.406, 0.732 * k, 0.576 * k, 0.024, '#243846', 0.04)
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 14; i++) {
      c.add(u + (i - 6.5) * 0.053 * k, v + sign * 0.549 * k, 0.163, 0.032 * k, 0.038 * k, 0.019, '#be985a')
      c.add(u + sign * 0.435 * k, v + (i - 6.5) * 0.067 * k, 0.162, 0.026 * k, 0.038 * k, 0.016, '#b49665')
    }
    for (let i = 0; i < 10; i++) {
      c.add(u + (i - 4.5) * 0.067 * k, v + sign * 0.39 * k, 0.376, 0.035 * k, 0.138 * k, 0.076, '#73869a')
    }
    for (const end of [-1, 1]) {
      const x = u + end * 0.416 * k,
        z = v + sign * 0.538 * k
      metal.plate(x, z, 0.126, 0.107 * k, 0.116 * k, 0.151, '#829cad', 0.033)
      c.add(x, z, 0.275, 0.063 * k, 0.016 * k, 0.008, '#172430')
    }
  }
  mark('CPU', cpu, 0.434, 0.734 * k)
  if (single) {
    for (let j = 0; j < 6; j++) {
      const x = u + (j - 2.5) * 0.148
      c.add(x, v + 0.934, 0.006, 0.111, 0.164, 0.084, '#18212b')
      c.add(x, v + 0.934, 0.089, 0.108, 0.072, 0.017, '#8294a0')
    }
  }
  const nx = nic.x,
    nz = nic.z,
    q = single ? 1.21 : 1
  parts
    .plate(nx, nz, 0.006, 0.775 * q, 0.554 * q, 0.082, '#09212b')
    .plate(nx, nz, 0.086, 0.715 * q, 0.501 * q, 0.053, '#111c24')
  metal.plate(nx, nz, 0.137, 0.687 * q, 0.485 * q, 0.125, '#91a4b2', 0.035)
  parts.plate(nx, nz - 0.014, 0.261, 0.642 * q, 0.391 * q, 0.013, '#172737', 0.035)
  for (const sign of [-1, 1]) {
    c.add(nx + sign * 0.164 * q, nz + 0.24 * q, 0.146, 0.245 * q, 0.028, 0.094, '#061114')
    for (let j = 0; j < 5; j++)
      c.add(nx + sign * 0.164 * q + (j - 2) * 0.038 * q, nz + 0.255 * q, 0.15, 0.021, 0.007, 0.042, '#ad905b')
    for (let j = 0; j < 6; j++)
      c.add(nx + sign * 0.31 * q, nz - (0.38 + j * 0.087) * q, 0.002, 0.08 * q, 0.039, 0.024, '#566a76')
  }
  mark('NIC', { x: nx, z: nz - 0.014 }, 0.28, 0.565 * q)
  const contact = shadow(w, d)
  base.add(contact.mesh, solid(parts.geometry()), solid(metal.geometry(), true), c.mesh(), circuit)
  return { base, sockets, contact, nic, cpu }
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
  // Recessed grilles, slide rails and retention screws. Their appearance
  // stays neutral: only the sampled chip planes and the NIC emit light.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 19; i++) {
      const x = side * (0.09 + i * 0.077)
      slats.add(x, 1.19, 0.153, 0.043, 0.035, 0.432, '#080e14')
      slats.add(x, 1.207, 0.374, 0.043, 0.013, 0.018, '#374554')
    }
    for (let i = 0; i < 12; i++) {
      slats.add(1.988 * side, (i - 5.5) * 0.154, 0.169, 0.026, 0.105, 0.37, '#0a121b')
      slats.add(1.645 * side, (i - 5.5) * 0.135, 0.977, 0.107, 0.041, 0.018, '#3a4b57')
    }
    slats.add(1.677 * side, 1.188, 0.123, 0.231, 0.049, 0.51, '#081119')
    slats.add(1.677 * side, 1.22, 0.176, 0.133, 0.043, 0.398, '#687988')
    slats.add(1.677 * side, 1.244, 0.224, 0.052, 0.012, 0.293, '#202e3d')
    for (const end of [-1, 1]) {
      const x = 1.873 * side,
        z = 0.83 * end
      metal.plate(x, z, 0.889, 0.119, 0.119, 0.033, '#748b9b', 0.032)
      slats.add(x, z, 0.922, 0.078, 0.016, 0.004, '#161923')
      for (let i = 0; i < 21; i++) {
        slats.add(
          side * (0.096 + i * 0.073),
          end * 0.941,
          0.977,
          0.043,
          0.076,
          0.009,
          i % 5 ? '#435365' : '#9a875f',
        )
      }
    }
  }
  const pick = new T.Mesh(new T.BoxGeometry(4, 1, 2.38))
  pick.position.y = 0.52
  pick.visible = false
  const contact = shadow(4, 2.38)
  root.add(contact.mesh, solid(chassis.geometry()), solid(metal.geometry(), true), slats.mesh(), pick)
  return { root, pick, contact }
}
