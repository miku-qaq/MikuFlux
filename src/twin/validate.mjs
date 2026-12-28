// Run from the project root. Everything here uses local synthetic fixtures.
// Vite serves an empty harness page, so the desktop bridge is never started.
import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const cacheDir = await mkdtemp(join(tmpdir(), 'mikuflux-webgl-'))
let server, browser
try {
  server = await createServer({
    configFile: false,
    cacheDir,
    server: { host: '127.0.0.1', port: 0, hmr: false },
    plugins: [
      {
        name: 'twin-test-page',
        configureServer(s) {
          s.middlewares.use((req, res, next) => {
            if (req.url !== '/__twin') return next()
            res.setHeader('Content-Type', 'text/html')
            res.end(
              '<!doctype html><meta charset="UTF-8"><style>body{margin:0}main{position:absolute;inset:0}</style><main></main>',
            )
          })
        },
      },
    ],
  })
  await server.listen()
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 900, height: 620 }, deviceScaleFactor: 2 })
  const faults = []
  page.on('pageerror', (e) => faults.push(e.message))
  page.on('console', (e) => {
    if (e.type() === 'error' && !e.text().includes('404')) faults.push(e.text())
  })
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__twin')
  const depth = await page.evaluate(async () => (await import('/tests/twin-depth.mjs')).checkDepth())
  console.log('Five-card depth checks, reversed opaque surface order', depth)
  for (const { label, drawn, changed } of depth) {
    // The logical view omits the solid PCB behind the five devices.
    assert.ok(drawn > (label.startsWith('logic ') ? 40_000 : 50_000), label + ': missing device surfaces')
    assert.equal(changed, 0, label + ': depth depends on draw order')
  }
  const result = await page.evaluate(async () => {
    const { engine } = await import('/src/twin/engine.ts')
    const { demoSample, servers } = await import('/src/demo.ts')
    const { layout } = await import('/src/twin/geometry.ts')
    const { boardPorts } = await import('/src/twin/board.ts')
    const { crossLayer } = await import('/src/twin/transit.ts')
    const { rig } = await import('/src/twin/camera.ts')
    const prototype = WebGL2RenderingContext.prototype
    const live = {}
    let allocations = 0
    for (const k of [
      'Buffer',
      'Shader',
      'Texture',
      'Program',
      'Framebuffer',
      'Renderbuffer',
      'VertexArray',
    ]) {
      const refs = new Set()
      for (const method of ['create', 'delete']) {
        const original = prototype[method + k]
        prototype[method + k] = function (...args) {
          const out = original.apply(this, args)
          if (method === 'create') {
            refs.add(out)
            allocations++
          } else refs.delete(args[0])
          live[k] = refs.size
          return out
        }
      }
    }
    const frames = [],
      stats = {},
      faults = []
    const root = document.querySelector('main')
    const wait = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const props = {
      lang: 'zh',
      theme: 'dark',
      selected: 0,
      focused: false,
      cluster: false,
      orbit: false,
      ortho: false,
      sample: demoSample(servers[0], 4, 'moe', 1712345025000),
      hosts: servers.map((name, i) => ({
        name,
        status: 'online',
        sample: demoSample(name, [4, 8, 2][i], 'moe', 1712345025000),
      })),
      settings: { quality: 'balanced', glow: true, shadows: true, animate: false, reduced: false },
      camera: { id: 0, action: 'reset' },
      onFps: (fps) => {
        if (fps) frames.push(fps)
      },
      onSelect: () => {},
      onLink: () => {},
      onHost: () => {},
    }
    for (let count = 1; count <= 32; count++) {
      const grid = layout(count)
      const { cpu, nic, single } = boardPorts(grid)
      for (const [port, w, d] of [
        [cpu, single ? 0.61 : 0.442, single ? 0.55 : 0.403],
        [nic, single ? 0.47 : 0.39, single ? 0.34 : 0.28],
      ]) {
        if (
          Math.abs(port.x) + w > grid.width / 2 ||
          Math.abs(port.z) + d > grid.depth / 2 ||
          grid.slots.some((p) => Math.abs(port.x - p.x) < 1.775 + w && Math.abs(port.z - p.z) < 1.48 + d)
        )
          faults.push('CPU or NIC overlaps a GPU or board boundary: ' + count)
      }
    }
    // Compare projected rack and board centers without waiting for wall-clock
    // time. Test both projections, including a resize while entering a GPU.
    for (const ortho of [false, true]) {
      const server = { ...props, ortho }
      const cluster = { ...server, cluster: true, sample: undefined }
      const board = { grid: layout(4) },
        racks = { grid: layout(cluster.hosts.length, true) }
      let active = cluster,
        model = racks
      const camera = rig(
        document.createElement('canvas'),
        () => active,
        () => model,
        () => {},
      )
      camera.resize(900, 620, true)
      camera.update(0, false)
      const opening = crossLayer(cluster, server, racks, board)
      const before = opening.source.clone().project(camera.camera())
      active = server
      model = board
      camera.change('reset')
      camera.fly(0.72, opening)
      camera.update(0, false)
      const after = opening.target.clone().project(camera.camera())
      if (Math.hypot(before.x - after.x, before.y - after.y) > 1e-5)
        faults.push('Projected host position jumped')
      const start = camera.distance
      camera.update(0.36, false)
      const mid = camera.distance
      camera.update(0.37, false)
      if (!(start > mid && mid > camera.distance && camera.progress === 1))
        faults.push('Invalid server transition')
      active = { ...server, focused: true, selected: 2 }
      camera.change('focus')
      camera.update(0.24, false)
      camera.resize(860, 630, true)
      if (!(camera.progress > 0 && camera.progress < 1)) faults.push('Resize interrupted GPU focus')
      camera.update(0.3, false)
      const target = camera.distance
      if (!(target < mid && camera.progress === 1)) faults.push('GPU focus was not completed')
      active = { ...server, settings: { ...server.settings, reduced: true } }
      camera.change('reset')
      if (camera.progress !== 1 || target >= camera.distance) faults.push('Reduced motion animated GPU focus')
      camera.dispose()
    }
    const doc = engine(root, props, (error) => faults.push(String(error)))
    const context = root.querySelector('canvas').getContext('webgl2')
    const sync = async (patch) => {
      doc.sync({ ...props, ...patch })
      await wait()
    }
    const snapshot = () => ({ ...live, labels: root.querySelectorAll('.mf-chip-tag').length })
    await wait()
    const start = snapshot(),
      cycles = []
    const missing = {
      ...props.sample,
      links: [],
      gpus: props.sample.gpus.map((g, i) => ({
        ...g,
        util: i === 2 ? null : g.util,
        memTotal: i === 2 ? null : g.memTotal,
        nvRx: null,
        nvTx: null,
        rx: i === 0 ? null : 298,
        tx: i === 0 ? null : 582,
      })),
    }
    const themes = []
    const luminance = (value) => {
      const rgb = value
        .match(/[0-9.]+/g)
        .slice(0, 3)
        .map((c) => +c / 255)
      return rgb
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
        .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0)
    }
    // Keep a nondefault camera and a stable sample. A full scene rebuild
    // would be visible in the creation counter even if live counts balance.
    const checkThemes = async (name, scenario) => {
      const state = {
        ...scenario,
        settings: { ...props.settings, reduced: true },
        camera: { id: 31, action: 'top' },
      }
      await sync(state)
      const canvas = root.querySelector('canvas')
      const labels = [...root.querySelectorAll('.mf-chip-tag')]
      const positions = () =>
        labels.map((t) => [t.style.transform, t.style.visibility, t.textContent].join('/')).join('|')
      const initial = positions(),
        created = allocations
      const firstColor = getComputedStyle(labels[0]).backgroundColor
      let contrast = Infinity
      for (const theme of ['light', 'dark', 'light', 'dark']) {
        await sync({ ...state, theme })
        if (allocations !== created || root.querySelector('canvas') !== canvas || context.isContextLost())
          faults.push(name + ': WebGL resources recreated during palette switch')
        if (positions() !== initial || labels.some((t) => !root.contains(t)))
          faults.push(name + ': camera, data or labels changed during palette switch')
        if ((getComputedStyle(labels[0]).backgroundColor === firstColor) !== (theme === 'dark'))
          faults.push(name + ': stale palette')
        for (const label of labels) {
          const bg = luminance(getComputedStyle(label).backgroundColor)
          for (const span of label.querySelectorAll('span,b')) {
            if (!span.textContent) continue
            const text = luminance(getComputedStyle(span).color)
            contrast = Math.min(contrast, (Math.max(bg, text) + 0.05) / (Math.min(bg, text) + 0.05))
          }
        }
      }
      if (contrast < 4.5) faults.push(name + ': nominal label foreground/background contrast below 4.5')
      themes.push({
        name,
        toggles: 4,
        webglAllocations: allocations - created,
        minContrast: contrast.toFixed(2),
      })
      await sync({ camera: { id: 32, action: 'reset' }, settings: { ...props.settings, reduced: true } })
    }
    // Local fixtures exercise real-provider UI semantics without connecting.
    const telemetry = {
      ...demoSample(servers[1], 4, 'compute', 1712345025000),
      source: 'SyntheticFixture',
      demo: false,
      links: [],
      processes: [
        { gpu: 0, pid: 203 },
        { gpu: 0, pid: 203 },
        { gpu: 0, pid: 334 },
      ],
    }
    await checkThemes('GPU process labels', { sample: telemetry })
    await sync({ sample: telemetry })
    const tags = [...root.querySelectorAll('.mf-chip-tag')]
    if (
      !tags[0]?.textContent.includes('进程 2') ||
      !tags[0]?.textContent.includes('显存') ||
      tags[0]?.querySelector('span:last-child')?.textContent !== telemetry.gpus[0].util + '%' ||
      tags[1]?.textContent.includes('进程')
    )
      faults.push('GPU task association or utilization wrong')
    await sync({ sample: { ...telemetry, processes: null } })
    if (tags.some((tag) => tag.textContent.includes('进程'))) faults.push('Stale task badge')
    const phb = {
      ...telemetry,
      links: telemetry.gpus.flatMap(({ index: from }, i) =>
        telemetry.gpus.slice(i + 1).map(({ index: to }) => ({ from, to, kind: 'PHB' })),
      ),
    }
    const pciTree = {
      ...phb,
      gpus: phb.gpus.map((g, i) => ({
        ...g,
        bus: '0000:0' + (i + 2) + ':00.0',
        numa: 0,
        numaSource: 'sysfs',
        pciPath: ['0000:00:01.0', '0000:01:0' + (i + 1) + '.0'],
      })),
    }
    await checkThemes('Logical GPU modules', { sample: pciTree, logical: true })
    await checkThemes('GPU peers', { sample: pciTree, logical: true, relations: true })
    await checkThemes('PCIe topology', { sample: phb })
    const badges = () =>
      [...root.querySelectorAll('.mf-chip-tag')].map((t) => t.querySelector('b')?.textContent).join(',')
    await sync({ sample: phb })
    const beforeSelect = allocations
    if (badges() !== ',PHB,PHB,PHB') faults.push('Missing PHB peer badges')
    const selectedTag = root.querySelector('.mf-chip-tag')
    const location = selectedTag.style.transform
    await sync({ sample: telemetry })
    if (badges() !== ',,,') faults.push('Peer badges remained after topology was lost')
    await sync({ sample: phb })
    if (
      badges() !== ',PHB,PHB,PHB' ||
      !root.contains(selectedTag) ||
      selectedTag.style.transform !== location ||
      allocations !== beforeSelect
    )
      faults.push('Camera or geometry reset on a topology-only change')
    await sync({ sample: phb, selected: 2 })
    if (badges() !== 'PHB,PHB,,PHB' || allocations !== beforeSelect)
      faults.push('Stale or rebuilt peer selection')
    const reduced = { ...props.settings, reduced: true }
    await sync({ sample: phb, selected: 2, focused: true, settings: reduced })
    if (badges() !== ',,,') faults.push('Peer badges inside focused card')
    await sync({ sample: telemetry, settings: reduced })
    if (badges() !== ',,,') faults.push('Stale peer badges without topology')

    // Card-level traffic does not identify an endpoint, even with a known
    // NVLink relation. Only a reported endpoint rate enables that track.
    const { buildModel } = await import('/src/twin/model.ts')
    const holder = document.createElement('div')
    const link = { from: 1, to: 2, kind: 'NV4' }
    const info = {
      ...props,
      sample: {
        ...telemetry,
        gpus: telemetry.gpus.map((g) => ({ ...g, nvTx: 722, nvRx: 410 })),
        links: [{ from: 0, to: 1, kind: 'PHB' }, link],
      },
    }
    const model = buildModel(holder, () => info)
    const tracks = model.root.children.filter((o) => o.userData.pick?.type === 'link')
    model.update(0, 0, 1)
    if (tracks.length !== 1 || tracks[0].visible) faults.push('Unmeasured inter-device track')
    link.reverse = 10
    model.update(0, 0, 1)
    const rates = tracks[0]?.material.uniforms.traffic.value
    if (!tracks[0]?.visible || rates.x !== 0 || rates.y <= 0) faults.push('Endpoint direction lost')
    link.reverse = null
    model.update(0, 0, 1)
    if (tracks[0]?.visible || rates?.lengthSq()) faults.push('Stale inter-device track')
    model.dispose()

    const logic = buildModel(holder, () => ({ ...info, logical: true }))
    const ribbons = []
    logic.update(0, 0, 1)
    logic.root.traverse((o) => {
      if (o.material?.uniforms?.traffic && o.userData.link != null) ribbons.push(o)
    })
    if (ribbons.length !== 1 || ribbons[0].visible) faults.push('Logical path invented a transfer')
    link.reverse = 12
    logic.update(0, 0, 1)
    const value = ribbons[0].material.uniforms.traffic.value
    if (!ribbons[0].visible || value.x !== 0 || value.y <= 0) faults.push('Logical path direction lost')
    link.reverse = null
    logic.update(0, 0, 1)
    if (ribbons[0].visible || value.lengthSq()) faults.push('Logical path retained stale throughput')
    logic.dispose()
    if (holder.childElementCount) faults.push('Logical badges not disposed')

    const { flow } = await import('/src/twin/flow.ts')
    const bus = flow({ x: 0, z: 0 }, { x: 1, z: 0 }, 'pcie')
    const { phase, traffic } = bus.mesh.material.uniforms
    const before = phase.value.clone()
    bus.update(377, null, 1 / 60, true)
    if (phase.value.x === before.x || phase.value.y !== before.y || traffic.value.y !== 0)
      faults.push('TX activity changed a missing RX lane')
    const tx = phase.value.clone()
    bus.update(0, 298, 1 / 60, true)
    if (phase.value.x !== tx.x || phase.value.y === tx.y || traffic.value.x !== 0)
      faults.push('RX activity changed a zero TX lane')
    const rx = phase.value.clone()
    bus.update(null, 0, 1 / 60, true)
    if (!phase.value.equals(rx) || traffic.value.lengthSq() !== 0)
      faults.push('Activity on missing or idle lanes')
    bus.mesh.geometry.dispose()
    bus.mesh.material.dispose()
    await checkThemes('HBM', {})
    await checkThemes('missing', { sample: missing })
    await checkThemes('focus', { focused: true })
    await checkThemes('GDDR pressure', { sample: demoSample(servers[1], 8, 'memory', 1712345025000) })
    await checkThemes('idle', { sample: demoSample(servers[0], 4, 'idle', 1712345025000) })
    await checkThemes('cluster', {
      cluster: true,
      hosts: props.hosts.map((h, i) =>
        i === 0 ? h : { ...h, status: i === 1 ? 'error' : 'offline', sample: undefined },
      ),
    })
    for (let i = 0; i < 5; i++) {
      await sync({ logical: true, sample: pciTree })
      await sync({ logical: true, relations: true, sample: pciTree, selected: 2 })
      await sync({ logical: true, sample: missing })
      await sync({ cluster: true, theme: 'light' })
      if (root.querySelector('.mf-logic-hud')) faults.push('Detached logic labels survived cluster switch')
      await sync({ sample: demoSample(servers[0], 16, 'compute', 1712345025000) })
      await sync({ sample: missing, theme: 'light' })
      if (root.querySelector('.mf-chip-tag[data-gpu="2"] > span:last-child')?.textContent !== '—')
        faults.push('Missing sample displayed as a number')
      await sync({ sample: demoSample(servers[1], 8, 'memory', 1712345025000) })
      await sync({})
      cycles.push(snapshot())
    }
    // Let one real cross-fade run and interrupt another one. The outgoing
    // scene must release its shadow map, color copy, geometry and every label.
    const moving = { ...props.settings, animate: true }
    for (const delay of [1000, 300]) {
      await sync({ cluster: true, sample: undefined, settings: moving })
      await new Promise((r) => setTimeout(r, delay))
      if (snapshot().labels !== props.hosts.length) faults.push('Stale labels while crossing layers')
      await sync({ settings: moving })
      await new Promise((r) => setTimeout(r, delay))
      await sync({ settings: { ...props.settings, reduced: true } })
      if (context.getError() !== context.NO_ERROR) faults.push('Cross-layer GL error')
      cycles.push(snapshot())
    }
    await sync({ focused: true, settings: { ...props.settings, reduced: true } })
    if (
      [...root.querySelectorAll('.mf-chip-tag')].filter((t) => t.style.visibility === 'visible').length !== 1
    )
      faults.push('Unexpected number of focused labels')
    for (const n of [4, 8, 'logical', 'cluster']) {
      frames.length = 0
      await sync({
        sample: demoSample(servers[0], +n || 4, 'moe', 1712345025000),
        cluster: n === 'cluster',
        logical: n === 'logical',
        theme: 'light',
        settings: { ...props.settings, animate: true },
      })
      await new Promise((resolve) => setTimeout(resolve, 4800))
      stats[n] = frames.slice()
    }
    doc.dispose()
    await wait()
    return { start, cycles, stats, themes, faults, after: snapshot(), lost: context.isContextLost() }
  })
  console.log('Chrome', browser.version(), '900×620 @2x Balanced')
  console.log('Theme hot switches, stable camera and labels', result.themes)
  console.log('FPS windows (light)', result.stats)
  console.log('Initial WebGL allocations', result.start)
  for (const cycle of result.cycles) assert.deepEqual(cycle, result.start)
  assert.deepEqual([...faults, ...result.faults], [])
  assert.equal(result.after.labels, 0)
  assert.equal(result.after.Buffer, 0)
  assert.equal(result.after.VertexArray, 0)
  assert.equal(result.lost, true)
  for (const frames of Object.values(result.stats)) assert.ok(frames.length)
  console.log('5 topology cycles, 2 cross-layer cycles and camera checks passed. Context lost on disposal.')
} finally {
  await browser?.close()
  await server?.close()
  await rm(cacheDir, { recursive: true, force: true })
}
