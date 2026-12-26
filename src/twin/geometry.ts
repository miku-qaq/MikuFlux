import * as T from 'three'

export type Point = { x: number; z: number }

export function layout(count: number, cluster = false) {
  const cols =
    count < 2 ? 1 : count <= 4 ? 2 : count <= 6 ? 3 : count <= 16 ? 4 : Math.ceil(Math.sqrt(count * 1.45))
  const rows = Math.max(1, Math.ceil(count / cols))
  const dx = cluster ? 4.7 : 4.6,
    dz = cluster ? 3.8 : 3.75
  // A single board has no gap between packages. Reserve a narrow service
  // strip for the CPU and network port while keeping the GPU at full scale.
  const service = !cluster && count === 1 ? 1.28 : 0
  const slots = Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / cols)
    const span = Math.min(cols, count - row * cols)
    return { x: ((i % cols) - (span - 1) / 2) * dx - service / 2, z: (row - (rows - 1) / 2) * dz }
  })
  return { cols, rows, slots, width: cols * dx + 0.45 + service, depth: rows * dz + 0.32 }
}

// Batch a stack of milled plates into a single mesh. Each facet has a hard
// normal, including both the upper and lower chamfer.
export class Parts {
  private positions: number[] = []
  private colors: number[] = []
  plate(
    x: number,
    z: number,
    y: number,
    width: number,
    depth: number,
    height: number,
    color: string,
    cut = 0.055,
    bevel = 0.012,
  ) {
    const tint = new T.Color(color)
    const b = Math.min(bevel, height * 0.46, width * 0.23, depth * 0.23)
    const section = (offset: number, altitude: number) => {
      const w = width / 2 - offset,
        d = depth / 2 - offset
      const r = Math.max(0.0001, Math.min(cut - offset * 0.58, w * 0.998, d * 0.998))
      return [
        [-w + r, -d],
        [-w, -d + r],
        [-w, d - r],
        [-w + r, d],
        [w - r, d],
        [w, d - r],
        [w, -d + r],
        [w - r, -d],
      ].map(([u, v]) => [x + u, altitude, z + v])
    }
    const tri = (a: number[], b: number[], c: number[]) => {
      this.positions.push(...a, ...b, ...c)
      for (let k = 0; k < 3; k++) this.colors.push(tint.r, tint.g, tint.b)
    }
    const bottom = section(b, y),
      top = section(b, y + height)
    const rings = b ? [bottom, section(0, y + b), section(0, y + height - b), top] : [bottom, top]
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8
      for (let k = 1; k < rings.length; k++) {
        const l = rings[k - 1],
          u = rings[k]
        tri(l[i], l[j], u[j])
        tri(l[i], u[j], u[i])
      }
      tri([x, y + height, z], top[i], top[j])
      tri([x, y, z], bottom[j], bottom[i])
    }
    return this
  }

  geometry() {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(this.positions, 3))
    g.setAttribute('color', new T.Float32BufferAttribute(this.colors, 3))
    g.computeVertexNormals()
    return g
  }
}

export function solid(g: T.BufferGeometry, metallic = false) {
  const m = new T.Mesh(
    g,
    new T.MeshStandardMaterial({
      vertexColors: true,
      metalness: metallic ? 0.77 : 0.19,
      roughness: metallic ? 0.235 : 0.62,
    }),
  )
  m.castShadow = m.receiveShadow = true
  return m
}

export class Components {
  private instances: { x: number; y: number; z: number; w: number; h: number; d: number; color: string }[] =
    []
  add(x: number, z: number, y: number, w: number, d: number, h: number, color: string) {
    this.instances.push({ x, z, y, w, d, h, color })
  }
  mesh() {
    const m = new T.InstancedMesh(
      new T.BoxGeometry(),
      new T.MeshStandardMaterial({
        metalness: 0.49,
        roughness: 0.41,
      }),
      this.instances.length,
    )
    this.instances.forEach(({ x, z, y, w, d, h, color }, i) => {
      m.setMatrixAt(i, new T.Matrix4().makeScale(w, h, d).setPosition(x, y + h / 2, z))
      m.setColorAt(i, new T.Color(color))
    })
    return m
  }
}

export function plane<G extends T.Material>(width: number, depth: number, y: number, mat: G) {
  const mesh = new T.Mesh(new T.PlaneGeometry(width, depth), mat)
  mesh.rotation.x = -Math.PI / 2
  mesh.position.y = y
  return mesh
}

export function canvasTexture(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  draw(canvas.getContext('2d')!)
  const map = new T.CanvasTexture(canvas)
  map.anisotropy = 4
  map.colorSpace = T.SRGBColorSpace
  return map
}

// Small procedural equirectangular studio environment. Reflections on the
// bevels follow the camera, without shipping an external HDR or loading a CDN.
export function environment() {
  const w = 256,
    h = 128
  const rgb = new Float32Array(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const u = x / w,
        v = y / h
      const panel = (a: number, b: number, r: number, s: number) =>
        Math.exp(-(((u - a) / r) ** 4) - ((v - b) / s) ** 4)
      const soft = 0.08 + 0.28 * v + 0.5 * v * v + 2.7 * panel(0.36, 0.78, 0.12, 0.09)
      const strip = 8 * panel(0.72, 0.62, 0.09, 0.018) + 4.3 * panel(0.16, 0.58, 0.014, 0.12)
      const rim = 4.86 * panel(0.91, 0.46, 0.07, 0.02) + 1.4 * panel(0.54, 0.48, 0.03, 0.09)
      const i = (y * w + x) * 4
      rgb[i] = soft * 0.86 + strip + rim * 0.37
      rgb[i + 1] = soft * 0.95 + strip + rim * 0.78
      rgb[i + 2] = soft + strip + rim
      rgb[i + 3] = 1
    }
  const tex = new T.DataTexture(rgb, w, h, T.RGBAFormat, T.FloatType)
  tex.mapping = T.EquirectangularReflectionMapping
  tex.needsUpdate = true
  return tex
}

export function disposeGraph(root: T.Object3D) {
  const geometries = new Set<T.BufferGeometry>(),
    materials = new Set<T.Material>(),
    textures = new Set<T.Texture>()
  root.traverse((object) => {
    if (!(object instanceof T.Mesh)) return
    if (object instanceof T.InstancedMesh) object.dispose()
    geometries.add(object.geometry)
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      materials.add(material)
      if (material.map) textures.add(material.map)
    }
  })
  geometries.forEach((g) => g.dispose())
  materials.forEach((m) => m.dispose())
  textures.forEach((t) => t.dispose())
  root.removeFromParent()
  root.clear()
}
