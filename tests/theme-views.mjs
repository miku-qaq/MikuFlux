// npm run build && node tests/theme-views.mjs
// A fresh Chrome context uses DEMO, an in-memory trace and emulated media only.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

const out = process.env.MIKUFLUX_TEST_OUTPUT || 'build/theme-views'
await mkdir(out, { recursive: true })
const server = await preview({
  build: { outDir: process.env.MIKUFLUX_TEST_DIST || 'dist' },
  preview: { host: '127.0.0.1', port: 0 },
})
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  const loc = (sel) => page.locator(sel)
  const click = (selector) => loc(selector).first().click()
  const shot = (name) => page.screenshot({ path: join(out, name + '.png'), animations: 'disabled' })
  const nav = (name) => click('[data-page="' + name + '"]')
  const paint = () =>
    page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    )
  async function follow(next) {
    await page.emulateMedia({ colorScheme: next })
    await page.waitForFunction((theme) => document.documentElement.dataset.theme === theme, next)
    await paint()
    assert.equal(await loc('html').getAttribute('data-appearance'), 'system')
    // Catch stale CSS even if the React context and the root attribute changed.
    const lum = await loc('.vx-root').evaluate((el) => {
      const rgb = getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number)
      return Math.round(0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2])
    })
    assert.ok(next === 'light' ? lum > 225 : lum < 55, next + ' surface did not update')
  }
  async function drag(selector, from, to) {
    const bounds = await loc(selector).boundingBox()
    const y = bounds.y + Math.min(50, bounds.height / 2)
    await page.mouse.move(bounds.x + from, y)
    await page.mouse.down()
    await page.mouse.move(bounds.x + to, y, { steps: 6 })
    await page.mouse.up()
    await paint()
  }
  // A legend change alone doesn't prove that a canvas repainted. Check actual
  // pixels in the bitmap against the first visible series' DOM color.
  async function canvasInk(canvas, marker) {
    await paint()
    const ink = await page.evaluate(
      ({ canvas, marker }) => {
        const node = document.querySelector(canvas)
        const color = getComputedStyle(document.querySelector(marker)).backgroundColor
        const [r, g, b] = color.match(/\d+/g).map(Number)
        const pixels = node.getContext('2d').getImageData(0, 0, node.width, node.height).data
        let count = 0
        for (let i = 0; i < pixels.length; i += 4) {
          if (
            pixels[i + 3] > 170 &&
            Math.abs(pixels[i] - r) < 4 &&
            Math.abs(pixels[i + 1] - g) < 4 &&
            Math.abs(pixels[i + 2] - b) < 4
          )
            count++
        }
        return { color, count }
      },
      { canvas, marker },
    )
    assert.ok(ink.count > 30, canvas + ' does not contain ' + ink.color)
    return ink.color
  }

  await page.goto(server.resolvedUrls.local[0])
  await loc('.demo').waitFor()
  await nav('gpu')
  await loc('.vx-chart-target canvas').waitFor()
  await follow('light')
  await click('.toolbar [title="暂停显示"]')
  await page.mouse.move(740, 610)
  await paint()
  await shot('monitor-light')
  await loc('.vx-chart select').selectOption('memUsed')
  await click('.vx-legend button')
  await drag('.vx-plot', 225, 604)
  const chartState = () =>
    page.evaluate(() => ({
      metric: document.querySelector('.vx-chart select').value,
      hidden: document.querySelector('.vx-legend button').getAttribute('aria-pressed'),
      zoom: !document.querySelector('.vx-chart .vx-icon').disabled,
      window: document.querySelector('.vx-foot span').textContent,
    }))
  const chart = await chartState()
  assert.equal(chart.metric, 'memUsed')
  assert.equal(chart.hidden, 'false')
  assert.ok(chart.zoom)
  const line = () => canvasInk('.vx-chart-target canvas', '.vx-legend button[aria-pressed="true"] i')
  const lightLine = await line()
  await follow('dark')
  assert.deepEqual(await chartState(), chart)
  assert.notEqual(await line(), lightLine)
  await shot('zoom-dark')
  await follow('light')
  assert.deepEqual(await chartState(), chart)
  assert.equal(await line(), lightLine)
  await loc('.vx-header .vx-segment button').nth(1).click()
  await loc('.vx-card').first().waitFor()
  assert.equal(await loc('.vx-card').count(), 4)
  await shot('cards-light')
  console.log('PASS · chart, bitmap colors, metric, hidden series and zoom')

  await loc('.vx-header .vx-segment button').nth(2).click()
  await loc('.cmp-gap').waitFor()
  assert.deepEqual(await chartState(), chart, 'details must not discard chart filters')
  assert.equal(await loc('.cmp-table tbody tr').count(), 3)
  await click('.cmp-gap')
  const stamp = () => loc('.cmp-table th time').textContent()
  assert.equal(await stamp(), await loc('.cmp-gap time').textContent())
  const readings = (await loc('.cmp-table td[data-pinned=true]').allTextContents()).map(Number)
  const gap = Number.parseFloat(await loc('.cmp-gap b').textContent())
  assert.equal(Math.max(...readings) - Math.min(...readings), gap)
  await follow('dark')
  assert.equal(await stamp(), await loc('.cmp-gap time').textContent())
  await click('.cmp-show')
  assert.equal(await loc('.cmp-table tbody tr').count(), 4)
  assert.equal(await loc('.cmp-trend svg').count(), 4)
  const peak = loc('.cmp-reading').nth(1)
  const peakTime = await peak.locator('time').textContent()
  await peak.click()
  assert.equal(await stamp(), peakTime)
  await page.mouse.move(20, 14)
  await shot('monitor-compare-dark')
  await loc('.cmp-bottom button').last().click()
  const sampleClock = () => loc('.vx-header .vx-source time').last().textContent()
  assert.equal(await sampleClock(), peakTime.slice(-12, -4))
  console.log('PASS · same-frame spread, hidden devices, peak inspection and history seek')

  await nav('process')
  await loc('.vx-procs').waitFor()
  assert.equal(await sampleClock(), peakTime.slice(-12, -4), 'processes must follow the same timestamp')
  await loc('.vx-query input').fill('python')
  await loc('.vx-tools select').first().selectOption('2')
  await click('.vx-tools button')
  await click('.vx-command')
  for (const theme of ['dark', 'light']) {
    await follow(theme)
    assert.equal(await loc('.vx-query input').inputValue(), 'python')
    assert.equal(await loc('.vx-tools select').first().inputValue(), '2')
    assert.equal(await loc('.vx-tools button').getAttribute('aria-pressed'), 'true')
    assert.equal(await loc('.vx-command').getAttribute('aria-expanded'), 'true')
    await shot('processes-' + theme)
  }
  assert.equal(await loc('.vp-count b').first().textContent(), '1')
  assert.match(await loc('.vp-detail code').textContent(), /--local-rank 2/)
  await click('.vp-clear')
  assert.equal(await loc('.vx-query input').inputValue(), '')
  assert.equal(await loc('.vx-tools select').first().inputValue(), '')
  assert.equal(await loc('.vx-tools button').getAttribute('aria-pressed'), 'false')
  await click('.vp-user')
  assert.equal(await loc('.vx-tools select').nth(1).inputValue(), await loc('.vp-user').first().textContent())
  await click('.vp-pid')
  await loc('.vp-detail .vx-device').first().waitFor()
  console.log('PASS · process search, device, owner, only mine, reset and PID details')

  await nav('timeline')
  await loc('.tabs button').nth(1).click()
  await loc('.vx-drop').waitFor()
  await shot('import-light')
  const traceEvents = Array.from({ length: 15 }, (_, i) => ({
    ph: 'X',
    name: ['GEMM', 'ncclDevKernel_AllReduce', 'Forward'][i % 3],
    pid: 8,
    tid: 3,
    ts: i * 5000,
    dur: 6500,
    args: { rank: 0, stream: i % 3, device: 0 },
    cat: i % 3 === 2 ? 'cpu_op' : 'kernel',
  }))
  await loc('.vx-trace input[type=file]').setInputFiles({
    name: 'fixture.trace.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ traceEvents })),
  })
  await loc('.vx-tracks canvas').waitFor()
  await loc('.vx-trace select[aria-label=Rank]').selectOption('0')
  await drag('.vx-tracks canvas', 170, 500)
  await click('.vx-events button')
  const traceState = () =>
    page.evaluate(() => ({
      selection: document.querySelector('.vx-event')?.textContent,
      range: document.querySelector('.vx-foot')?.textContent,
      rank: document.querySelector('.vx-trace select[aria-label=Rank]').value,
      count: document.querySelectorAll('.vx-events tbody tr').length,
    }))
  const trace = await traceState()
  assert.equal(trace.rank, '0')
  assert.match(trace.selection, /GEMM/)
  assert.ok(trace.count > 1 && trace.count < traceEvents.length)
  const track = () => canvasInk('.vx-tracks canvas', '.vx-trace .vx-legend i')
  const lightTrack = await track()
  await shot('trace-light')
  await follow('dark')
  assert.notEqual(await track(), lightTrack)
  assert.deepEqual(await traceState(), trace)
  await shot('trace-dark')
  await follow('light')
  assert.equal(await track(), lightTrack)
  assert.deepEqual(await traceState(), trace)
  console.log('PASS · imported trace, canvas colors, selected span, rank and time range')

  const playback = () => loc('.vx-trace .vx-segment button').nth(1).click()
  const graph = loc('.tp-graph')
  const cursor = async () => Number(await graph.getAttribute('aria-valuenow'))
  const active = () => loc('.tp-event strong').allTextContents()
  const overlap = async () => (await loc('.tp-summary span').getAttribute('data-overlap')) === 'true'
  const next = () => graph.press('ArrowRight')
  await playback()
  assert.ok(Number(await graph.getAttribute('aria-valuemin')) > 0)
  assert.ok(Number(await graph.getAttribute('aria-valuemax')) < 76500)
  assert.ok((await active()).includes('GEMM'))
  await click('.vx-trace .vx-segment button')
  assert.deepEqual(await traceState(), trace)

  const span = (name, ts, dur, rank = 0, device = 0, cat = 'kernel') => ({
    ph: 'X',
    name,
    ts,
    dur,
    cat,
    pid: 4,
    args: { rank, device },
  })
  await loc('.vx-trace input[type=file]').setInputFiles({
    name: 'playback.trace.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify([
        span('Encoder.Forward', 0, 40000, 0, 0, 'cpu_op'),
        span('bf16_gemm', 5000, 28000),
        span('ncclDevKernel_AllGather', 8000, 5000, 1, 1),
        span('ncclDevKernel_AllReduce', 18000, 20000),
        span('Encoder.Backward', 50000, 10000, 0, 0, 'cpu_op'),
      ]),
    ),
  })
  await loc('.vx-tracks canvas').waitFor()
  await playback()
  assert.deepEqual(await active(), ['Encoder.Forward'])
  await next()
  await next()
  assert.equal(await cursor(), 8000)
  assert.equal(await overlap(), false, 'cross-rank kernels must not count as overlap')
  await loc('.vx-trace select[aria-label=Rank]').selectOption('0')
  await loc('.vx-trace select[aria-label=设备]').selectOption('0')
  assert.equal(await cursor(), 0)
  await next()
  await next()
  assert.equal(await cursor(), 18000)
  assert.equal(await overlap(), true)
  assert.deepEqual(await active(), ['Encoder.Forward', 'bf16_gemm', 'ncclDevKernel_AllReduce'])
  const ink = () => canvasInk('.tp-graph canvas', '.vx-trace .vx-legend i')
  const lightBands = await ink()
  await shot('trace-playback-light')
  await follow('dark')
  assert.notEqual(await ink(), lightBands)
  assert.equal(await cursor(), 18000)
  await shot('trace-playback-dark')
  const width = (await graph.boundingBox()).width
  await drag('.tp-graph', width / 3, width * 0.75)
  assert.deepEqual(await active(), [], 'missing events must leave a gap')
  const pausedAt = await cursor()
  await click('.tp-play')
  await page.waitForFunction(
    (t) => Number(document.querySelector('.tp-graph').getAttribute('aria-valuenow')) > t,
    pausedAt,
  )
  await click('.tp-play')
  const afterPause = await cursor()
  await paint()
  assert.equal(await cursor(), afterPause)
  await next()
  assert.deepEqual(await active(), ['Encoder.Backward'])
  await click('.tp-event')
  assert.match(await loc('.vx-event').textContent(), /Encoder\.Backward/)
  console.log('PASS · offline playback, event stepping, overlap, filters, gaps, pause and inspection')
  assert.deepEqual(errors, [])
  console.log('Chrome', browser.version(), '· appearance follows browser media · output', out)
} finally {
  await browser?.close()
  await server.close()
}
