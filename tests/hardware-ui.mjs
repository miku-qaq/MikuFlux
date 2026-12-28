import { strict as assert } from 'node:assert'
import { mkdir } from 'node:fs/promises'
import { preview } from 'vite'
import { chromium } from 'playwright-core'

// All samples, GPU identifiers and connections in this test are synthetic.
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1540, height: 930 }, colorScheme: 'dark' })
const host = 'topology.invalid',
  dir = 'build/hardware-ui'
const errors = []
page.setDefaultTimeout(8000)
page.on('pageerror', (e) => errors.push(e.message))
const $ = (s) => page.locator(s)
const send = (event) => page.evaluate((e) => window.receive(e), event)
const ts = Date.now()
const gpus = [
  [8, 1, '82', ['80:02', '81:01']],
  [3, 0, '03', ['00:01', '02:01']],
  [7, 1, '83', ['80:02', '81:02']],
  [2, 0, '04', ['00:01', '02:02']],
  [5, 0, '05', ['00:01', '02:03']],
].map(([index, numa, bus, path]) => ({
  index,
  name: 'NVIDIA RTX A6000',
  vendor: 'NVIDIA',
  uuid: 'fixture-' + index,
  numa,
  numaSource: 'sysfs',
  bus: '0000:' + bus + ':00.0',
  pciPath: path.map((b) => '0000:' + b + '.0'),
  util: 10 * index,
  memUsed: 2000 * index,
  memTotal: 49140,
  memUtil: 12,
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
const sample = {
  host,
  ts,
  remoteTs: ts,
  interval: 2,
  source: 'fixture',
  user: null,
  system: null,
  processes: [],
  gpus,
  links: gpus.flatMap((g, i) =>
    gpus.slice(i + 1).map((b) => ({ from: g.index, to: b.index, kind: g.numa === b.numa ? 'PXB' : 'SYS' })),
  ),
}
async function shot(label) {
  await page.waitForTimeout(300)
  await page.screenshot({ path: dir + '/' + label + '.png' })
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
  await send({ type: 'history', host, id: q.id, lines: [JSON.stringify(sample)], done: true })
  const canvas = $('canvas[aria-label="3D Digital Twin"]')
  await $('.mf-chip-tag').first().waitFor()
  await canvas.click({ position: { x: 50, y: 165 } })
  await $('.mf-fabric-button').click()
  await $('.mf-fabric-legend').waitFor()
  assert.deepEqual(await $('.mf-bus-leaf b').allTextContents(), ['GPU 3', 'GPU 2', 'GPU 5', 'GPU 8', 'GPU 7'])
  assert.equal(await $('.mf-bus-root').count(), 2)
  assert.equal(await $('.mf-bus-bridge').count(), 7)
  await shot('hierarchy')
  for (const [i, g] of gpus.entries()) {
    const tag = $('.mf-chip-tag').nth(i)
    assert.ok(await tag.isVisible())
    assert.ok((await tag.innerText()).includes(g.bus.slice(5)))
    assert.ok((await tag.innerText()).includes(g.util + '%'))
  }
  await $('.mf-bus-leaf button').filter({ hasText: 'GPU 8' }).click()
  await $('.gpu-title').waitFor()
  assert.match(await $('.gpu-title').innerText(), /GPU 8/)
  assert.match(await $('.mf-buses').innerText(), /NUMA 1/)
  assert.equal(await $('.mf-bus-bridge').count(), 2)
  await shot('selected')
  await $('.gpu-title button').click()
  await $('.stage.focused').waitFor()
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.mf-chip-tag')).filter((t) => t.style.visibility === 'visible')
        .length === 1,
  )
  assert.equal(await $('.mf-fabric-button').count(), 0)
  assert.equal(await $('.mf-chip-tag:visible').count(), 1)
  await $('.gpu-title button').click()
  await $('.mf-fabric-button').waitFor()
  assert.equal(await $('.mf-fabric-button').getAttribute('aria-pressed'), 'false')
  // Match the portrait rotation from the five-card depth regression.
  await canvas.evaluate((c) =>
    c.dispatchEvent(new WheelEvent('wheel', { shiftKey: true, deltaX: -457, deltaY: -94 })),
  )
  await shot('portrait')
  const boxes = await $('.mf-chip-tag:visible').evaluateAll((tags) =>
    tags.map((t) => t.getBoundingClientRect().toJSON()),
  )
  assert.equal(boxes.length, 5)
  for (const [i, a] of boxes.entries())
    for (const b of boxes.slice(i + 1))
      assert.ok(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom)
  assert.equal(
    await page.evaluate(() => window.out.some((m) => m.type === 'connect' || m.type === 'traceStart')),
    false,
  )
  assert.deepEqual(errors, [])
  console.log(
    'PASS · dual NUMA and shared PCI bridges, reordered GPU labels, device focus, independent camera and five-card rotation',
  )
} catch (e) {
  await shot('failure')
  throw e
} finally {
  await browser.close()
  await server.close()
}
