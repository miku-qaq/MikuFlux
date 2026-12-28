import { strict as assert } from 'node:assert'
import { mkdir } from 'node:fs/promises'
import { preview } from 'vite'
import { chromium } from 'playwright-core'

// All samples, GPU identifiers and connections in this test are synthetic.
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1540, height: 930 }, colorScheme: 'dark' })
const host = 'logic.invalid',
  dir = 'build/logical-ui'
const errors = []
page.setDefaultTimeout(8000)
page.on('pageerror', (e) => errors.push(e.message))
const $ = (s) => page.locator(s)
const send = (event) => page.evaluate((e) => window.receive(e), event)
const ts = Date.now()

const gpus = [
  [5, 1, '83', ['80:01', '82:01']],
  [2, 0, '03', ['00:01', '02:01']],
  [7, 1, '84', ['80:01', '82:02']],
  [3, 0, '04', ['00:01', '02:02']],
].map(([index, numa, bus, path]) => ({
  index,
  name: numa === 0 ? 'NVIDIA RTX A6000' : 'NVIDIA RTX A5000',
  vendor: 'NVIDIA',
  uuid: 'fixture-' + index,
  numa,
  numaSource: 'sysfs',
  bus: '0000:' + bus + ':00.0',
  pciPath: path.map((b) => '0000:' + b + '.0'),
  memTotal: numa === 0 ? 49140 : 24564,
  temp: 44,
  power: 85,
  powerLimit: 300,
  clock: 1275,
  memClock: 1300,
  ecc: 0,
  rx: 0,
  tx: 0,
  nvRx: null,
  nvTx: null,
}))
const links = gpus.flatMap((g, i) =>
  gpus.slice(i + 1).map((b) => ({ from: g.index, to: b.index, kind: g.numa === b.numa ? 'NV4' : 'SYS' })),
)
// An incomplete recording at the start, two ranks training, then confirmed idle.
function frame(i) {
  const t = ts + (i - 60) * 1000
  const missing = i < 2
  const step = 40 + i
  const processes = missing
    ? null
    : i === 60
      ? []
      : [2, 5].map((gpu, rank) => ({
          gpu,
          pid: 1200 + gpu,
          name: 'python',
          user: 'fixture',
          command: null,
          framework: 'pytorch-autograd',
          memory: rank === 0 ? 32140 : 16140,
          elapsed: 45 + i,
          observation: {
            scope: 'owner',
            started: 134,
            family: 'Qwen',
            layers: 32,
            rank,
            world: 2,
            runId: 'a'.repeat(24),
            stepScope: 'matched',
            step,
            loss: 3 - i / 50,
            output: 'file',
            logAt: t - 200,
            sm: 72 + rank,
            smAt: t - 200,
            phase: 'backward',
            activeLayer: 21,
            events: [
              { step, phase: 'forward', activeLayer: 2 },
              { step, phase: 'backward', activeLayer: 21 },
            ],
          },
        }))
  return {
    host,
    ts: t,
    remoteTs: t,
    interval: 1,
    source: 'fixture',
    user: 'fixture',
    system: missing ? null : { cpuModel: 'AMD EPYC 7763 64-Core Processor', cores: 128, cpu: 14, ts: t },
    processes,
    gpus: gpus.map((g) => {
      const busy = processes?.some((p) => p.gpu === g.index)
      return {
        ...g,
        ...(missing ? { numa: null, numaSource: null, bus: null, pciPath: null } : {}),
        util: missing ? null : busy ? 80 + (i % 12) : 0,
        memUsed: missing ? null : busy ? (g.numa === 0 ? 32800 : 16800) : 500,
        memUtil: missing ? null : busy ? 52 : 0,
      }
    }),
    links: missing ? [] : links,
  }
}
async function shot(label) {
  await page.mouse.move(2, 2)
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  await page.screenshot({ path: dir + '/' + label + '.png' })
}
async function checkLabels(count) {
  const boxes = await $('.mf-logic-hud :is(.mf-chip-tag, .mf-logic-work, .mf-logic-hub):visible').evaluateAll(
    (tags) => tags.map((tag) => tag.getBoundingClientRect().toJSON()),
  )
  assert.equal(boxes.length, count)
  for (const [i, a] of boxes.entries())
    for (const b of boxes.slice(i + 1))
      assert.ok(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom)
}
try {
  await mkdir(dir, { recursive: true })
  await page.addInitScript(() => {
    localStorage.setItem('mf-preferences', JSON.stringify({ reduced: true }))
    window.out = []
    window.webkit = {
      messageHandlers: {
        desktop: {
          postMessage(m) {
            window.out.push(m)
          },
        },
      },
    }
  })
  await page.goto(server.resolvedUrls.local[0])
  await page.waitForFunction(() => window.out.some((m) => m.type === 'ready'))
  await send({ type: 'aliases', aliases: [host] })
  await send({ type: 'recent', host, ts })
  await page.waitForFunction(() => window.out.some((m) => m.type === 'history'))
  const q = await page.evaluate(() => window.out.filter((m) => m.type === 'history').at(-1))

  const lines = Array.from({ length: 61 }, (_, i) => JSON.stringify(frame(i)))
  await send({ type: 'history', host, id: q.id, lines, done: true })
  const canvas = $('canvas[aria-label="3D Digital Twin"]')
  const logical = $('.mf-logical-button[aria-pressed="true"]')
  await logical.waitFor()
  await $('.mf-logic-hub[data-id="0000:00"]').waitFor()
  await canvas.click({ position: { x: 50, y: 165 } })
  assert.match(await $('.mf-logic-hub[data-id="0000:00"]').innerText(), /NUMA 0/)
  assert.match(await $('.mf-logic-hub[data-id="0000:80"]').innerText(), /NUMA 1/)
  assert.equal(await $('.mf-bus-root').count(), 2)
  assert.equal(await $('.mf-chip-tag:visible').count(), 4)
  assert.equal(await $('.mf-logic-card').filter({ hasText: '空闲' }).count(), 4)
  assert.equal(await $('.mf-logic-work:visible').count(), 0)
  assert.equal(await $('.mf-cpu-model').innerText(), 'AMD EPYC 7763 64-Core Processor')
  assert.match(await $('.mf-host-cpu').innerText(), /EPYC 7763/)
  assert.equal(await $('.mf-chip-tag[data-gpu="5"] .mf-chip-model').innerText(), 'RTX A5000')
  assert.equal(await $('.mf-chip-tag[data-gpu="2"] .mf-chip-model').innerText(), 'RTX A6000')
  for (const [model, cards] of [
    ['A6000', '2, 3'],
    ['A5000', '5, 7'],
  ]) {
    const group = $('.mf-hw-models dd').filter({ hasText: model })
    assert.equal(await group.locator('small').innerText(), 'GPU ' + cards)
    assert.match(await group.locator('b').innerText(), /× 2/)
  }

  // Seek inside the training segment without relying on a local wall-clock format.
  const lane = $('.ta-lane[data-index="2"]')
  const box = await lane.locator('.ta-cells').boundingBox()
  await page.mouse.click(box.x + (box.width * 54.25) / 60, box.y + box.height / 2)
  const worker = $('button.mf-logic-job[data-gpu="2"][data-pid="1202"]')
  await worker.waitFor()
  const paused = await $('.at-time').innerText()
  const row = await worker.innerText()
  for (const label of ['SM 72%', 'Rank 0', 'Step 94', '反向 L22']) assert.ok(row.includes(label), label)
  await canvas.click({ position: { x: 50, y: 165 } })
  assert.equal(await $('.mf-logic-job').count(), 2)
  await $('.mf-logic-work[data-gpu="5"]').waitFor()
  for (const [key, color] of [
    ['nv', '--gold'],
    ['process', '--purple'],
  ]) {
    const matches = await $('.legend .mf-' + key + '-key i').evaluate((icon, color) => {
      const actual = getComputedStyle(icon).backgroundColor
      const expected = document.createElement('i')
      expected.style.backgroundColor = 'var(' + color + ')'
      icon.after(expected)
      const value = getComputedStyle(expected).backgroundColor
      expected.remove()
      return actual === value
    }, color)
    assert.ok(matches, key + ' legend color')
  }
  await shot('overview')
  await checkLabels(8)

  await $('.mf-chip-tag[data-gpu="2"]').click()
  await $('.mf-relations').click()
  assert.equal(await $('.mf-relations').getAttribute('aria-pressed'), 'true')
  await $('.mf-chip-tag[data-gpu="3"] b').filter({ hasText: 'NV4' }).waitFor()
  assert.match(await $('.mf-chip-tag[data-gpu="5"] b').innerText(), /SYS/)
  assert.equal(await $('.mf-logic-hub:visible').count(), 0)
  assert.equal(await $('.mf-device-model').innerText(), 'NVIDIA RTX A6000')
  assert.match(await $('.identity .mf-cpu-model').innerText(), /EPYC 7763/)
  await shot('peers')
  await checkLabels(6)
  await $('.mf-relations').click()

  await $('.mf-board-button').click()
  await $('.mf-board-button[aria-pressed="true"]').waitFor()
  assert.equal(await $('.mf-logic-hud').count(), 0)
  await $('.mf-fabric-button').click()
  await $('.mf-fabric-legend').waitFor()
  await $('.mf-logical-button').click()
  await logical.waitFor()
  await worker.click()
  await $('.mf-job-scene[data-stage="backward"]').waitFor()
  assert.match(await $('.jt-log strong').innerText(), /94/)
  assert.match(await $('.jt-source').innerText(), /1202/)
  const map = $('.mf-js-map')
  const recorded = map.locator('button[aria-current=true]')
  assert.equal(await map.locator('button').count(), 16)
  assert.equal(await map.locator('[data-seen=true]').count(), 2)
  assert.match(await recorded.getAttribute('aria-label'), /21–22.*反向 22/)
  assert.match(await $('.jt-cpu-model').innerText(), /EPYC 7763/)
  await shot('task')
  await $('.jlp-strip').press('Home')
  await $('.mf-job-scene[data-stage="forward"]').waitFor()
  assert.equal(await map.locator('[data-seen=true]').count(), 1)
  assert.match(await recorded.getAttribute('aria-label'), /3–4.*前向 3/)
  assert.equal(await map.locator('button[aria-label*="反向"]').count(), 0)
  await recorded.press('ArrowDown')
  await page.keyboard.press('Enter')
  assert.match(await map.locator('button[aria-pressed=true]').getAttribute('aria-label'), /5–6.*未见记录/)
  assert.match(await recorded.getAttribute('aria-label'), /3–4.*前向 3/)
  await $('.jt-board').click()
  await logical.waitFor()
  assert.match(await $('.gpu-title').innerText(), /GPU 2/)
  assert.equal(await lane.getAttribute('data-active'), 'true')
  assert.equal(await $('.at-time').innerText(), paused)
  await worker.waitFor()

  await $('.playback button').first().click()
  await $('.mf-logic-hub[data-id="host"]').waitFor()
  assert.match(await $('.mf-logic-inspector').innerText(), /进程未采集/)
  assert.equal(await lane.locator('.ta-util').innerText(), '—')
  assert.equal(await $('.mf-host-cpu').count(), 0)
  assert.equal(await $('.mf-cpu-model').innerText(), '型号未采集')
  assert.equal(await $('.mf-logic-work:visible,.mf-logic-job').count(), 0)
  await $('.playback select').selectOption('4')
  await $('.playback button').nth(1).click()
  await worker.waitFor()
  await $('.playback button[title="暂停回放"]').click()
  await $('.mf-logic-hub[data-id="0000:00"]').waitFor()
  assert.match(await $('.live-indicator').innerText(), /已暂停/)
  assert.notEqual(await $('.at-time').innerText(), paused)
  assert.equal(
    await page.evaluate(() => window.out.some((m) => m.type === 'connect' || m.type === 'traceStart')),
    false,
  )
  assert.deepEqual(errors, [])
  console.log(
    'PASS · logical 3D topology, peers, board, process navigation, log phases and recording playback',
  )
} catch (e) {
  await shot('failure')
  throw e
} finally {
  await browser.close()
  await server.close()
}
