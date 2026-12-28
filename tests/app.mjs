// npm run build && node tests/app.mjs. Uses local Chrome, never loads the user's browser profile.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { preview } from 'vite'
const out = 'build/browser'
await mkdir(out, { recursive: true })
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ colorScheme: 'dark', viewport: { width: 1440, height: 900 } })
const failed = []
const report = { version: browser.version(), sizes: [], failed }
page.on('pageerror', (e) => failed.push(e.message))
page.on('console', (m) => {
  if (m.type() === 'error') failed.push(m.text())
})
page.setDefaultTimeout(10000)
const $ = (selector) => page.locator(selector)
async function shot(name) {
  await page.waitForTimeout(400)
  await page.screenshot({ path: out + '/' + name + '.png' })
}
try {
  await page.goto(server.resolvedUrls.local[0])
  await $('.mf-chip-tag').first().waitFor()
  await $('.preparing').waitFor({ state: 'detached' })
  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
    [1512, 982],
    [1728, 1117],
    [1920, 1080],
    [760, 540],
    [1080, 720],
  ]) {
    await page.setViewportSize({ width, height })
    await shot('size-' + width)
    const layout = await page.evaluate(() => {
      const bounds = (sel) => document.querySelector(sel).getBoundingClientRect()
      const stage = bounds('.stage')
      const tags = [...document.querySelectorAll('.mf-chip-tag')]
        .filter((e) => getComputedStyle(e).visibility === 'visible')
        .map((e) => e.getBoundingClientRect())
      const overlaps = (a, b) => a.right > b.left && a.left < b.right && a.top < b.bottom && a.bottom > b.top
      return {
        width: innerWidth,
        height: innerHeight,
        stage: [stage.width, stage.height],
        visible: tags.length,
        clipped: tags.filter(
          (t) => t.x < stage.x || t.y < stage.y || t.right > stage.right || t.bottom > stage.bottom,
        ).length,
        collisions: tags.filter((t, i) =>
          [
            ...tags.slice(0, i),
            bounds('.tools'),
            bounds('.legend'),
            bounds('.scenario'),
            bounds('.zoom'),
          ].some((r) => overlaps(t, r)),
        ).length,
        overflow: ['.toolbar', '.time-head', '.controls', '.legend'].filter((s) => {
          const el = document.querySelector(s)
          return el.scrollWidth > el.clientWidth + 1
        }),
      }
    })
    report.sizes.push(layout)
    assert.equal(layout.visible, 4)
    assert.equal(layout.clipped + layout.collisions, 0)
    assert.deepEqual(layout.overflow, [])
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  const inspector = $('.inspector')
  if (!(await inspector.count())) await $('.toolbar>button:last-child').click()
  await $('.toolbar button[title="暂停显示"]').click()
  await page.waitForTimeout(100)
  const frozen = await $('.toolbar time').textContent()
  await page.waitForTimeout(1300)
  assert.equal(await $('.toolbar time').textContent(), frozen)
  const sync = await page.evaluate(() => ({
    gpu: document.querySelector('.mf-chip-tag span:last-child').innerText,
    inspect: document.querySelector('.metric strong').textContent,
    lane: document.querySelector('.lane>span').textContent,
  }))
  assert.equal(sync.gpu, sync.inspect)
  assert.equal(sync.gpu, sync.lane)
  report.synced = true
  await $('.live-button').click()
  assert.notEqual(await $('.toolbar time').textContent(), frozen)
  await $('.signal')
    .nth(1)
    .click({ position: { x: 90, y: 8 } })
  assert.match(await $('.gpu-title').innerText(), /GPU 1/)
  await $('.playback select').selectOption('4')
  await $('.playback button').last().click()
  await page.waitForTimeout(1000)
  assert.equal(await $('.live-indicator').innerText(), '回放')
  await $('.live-button').click()
  for (const value of ['idle', 'compute', 'dp', 'tp', 'pp', 'memory', 'comm', 'imbalance', 'moe']) {
    await $('.scenario select').selectOption(value)
    await page.waitForTimeout(550)
    if (value === 'idle') assert.equal(await $('.metric strong').first().textContent(), '0%')
    if (['idle', 'compute', 'comm'].includes(value)) await shot(value)
  }
  await $('.all').click()
  await shot('cluster')
  await $('.host').first().click()
  await $('.tools select').selectOption('top')
  await page.waitForTimeout(700)
  await shot('top')
  await $('.tools button').last().click()
  await $('[data-prefs]').click()
  await $('.modal select[aria-label="Demo GPUs"]').selectOption('1')
  await $('.modal select[aria-label="Language"]').selectOption('en')
  await $('.modal header button').click()
  await shot('single-en')
  assert.equal(await $('.mf-chip-tag').count(), 1)
  await $('.toolbar button[title="Full screen"]').click()
  await page.waitForTimeout(400)
  report.fullscreen = await page.evaluate(() => !!document.fullscreenElement)
  assert.ok(report.fullscreen)
  await page.evaluate(() => document.exitFullscreen())
  for (const id of ['overview', 'gpu', 'process', 'alerts', 'timeline']) {
    await $('[data-page="' + id + '"]').click()
    await shot(id)
    if (id === 'overview') {
      assert.match(await $('.mf-overview-cpu').first().innerText(), /EPYC 7763/)
      assert.match(await $('.overview-gpu .mf-device-model').first().innerText(), /H100/)
    }
  }
  await $('.tabs button').nth(1).click()
  await shot('trace')
  await $('.mode').click()
  await shot('offline')
  assert.equal(await $('.host .online').count(), 0)
  assert.deepEqual(failed, [])
} finally {
  await writeFile(out + '/results.json', JSON.stringify(report, null, 2))
  console.log(report)
  await browser.close()
  server.httpServer.close()
}
