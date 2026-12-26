// Run with node tests/bridge.mjs. In-memory desktop bridge only. No Swift,
// OpenSSH, shell command, system notification, database or save panel is used.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const output = 'build/bridge'
await mkdir(output, { recursive: true })
const cacheDir = await mkdtemp(join(tmpdir(), 'mikuflux-bridge-'))
const alpha = 'fixture-a.invalid'
const beta = 'fixture-b.invalid'
const pid = 49007
const time = Date.now()
const failures = []
const checks = []

function frame(host, offset, util, processes = true) {
  const a = host === alpha
  return {
    host, ts: time + offset, interval: 1, source: 'TEST FIXTURE', user: 'fixture',
    gpus: [{
      index: 0, name: a ? 'Fixture A' : 'Fixture B', uuid: 'GPU-TEST-' + (a ? 'A' : 'B'),
      vendor: 'NVIDIA', util, memUsed: 12288, memTotal: 24576, memUtil: 47,
      temp: 49, power: 121, powerLimit: 300, clock: 1425, memClock: 2700,
      rx: 50, tx: 360, nvRx: null, nvTx: null, ecc: null,
    }],
    processes: processes ? [{
      pid, gpu: 0, user: 'fixture', name: 'fixture-worker', memory: 11000, elapsed: 42,
      command: 'do-not-export-this-fixture-command',
    }] : [],
    system: null, links: [],
  }
}
function pass(name) {
  checks.push(name)
  console.log('PASS', name)
}
function verify(name, actual, expected) {
  if (actual === expected) pass(name)
  else {
    failures.push({ name, expected, actual })
    console.error('FAIL', name, { expected, actual })
  }
}

let server, browser
try {
  server = await createServer({
    cacheDir, logLevel: 'warn',
    optimizeDeps: { include: [
      'react', 'react-dom/client', 'react/jsx-dev-runtime', 'three', 'lucide-react',
      'echarts/core', 'echarts/components', 'echarts/charts', 'echarts/renderers',
    ] },
    server: { host: '127.0.0.1', port: 5881, watch: null, hmr: false },
  })
  await server.listen()
  const url = server.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(10000)
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(url).origin) return route.continue()
    failures.push('Non-local request blocked')
    return route.abort()
  })
  page.on('pageerror', error => failures.push(error.message))
  page.on('console', msg => { if (msg.type() === 'error') failures.push(msg.text()) })
  // Keep Date.now stable while awaiting real browser paint and dynamic imports.
  await page.clock.setFixedTime(time)
  await page.addInitScript(({ pid }) => {
    window.bridgeLog = []
    window.webkit = { messageHandlers: { desktop: {
      postMessage(data) { window.bridgeLog.push(structuredClone(data)) },
    } } }
    localStorage.setItem('mf-preferences', JSON.stringify({
      quality: 'low', animate: false, lang: 'en', interval: 1, rules: { pid, notify: true },
    }))
  }, { pid })
  const get = selector => page.locator(selector)
  const click = selector => get(selector).first().click()
  const hostButton = host => get('.host').filter({ hasText: host })
  const nav = name => click('[data-page="' + name + '"]')
  const shot = name => page.screenshot({ path: output + '/' + name + '.png' })
  const messages = type => page.evaluate(type => window.bridgeLog.filter(m => m.type === type), type)
  const awaitType = type => page.waitForFunction(type => window.bridgeLog.some(m => m.type === type), type)
  const emit = async (...events) => {
    await page.evaluate(events => { for (const event of events) window.receive(event) }, events)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  }
  const sample = value => ({ type: 'sample', sample: value })
  const status = (host, status, error) => ({ type: 'status', host, status, error })
  const metric = () => get('.inspector .metric strong').first().textContent()
  const lane = () => get('.lane > span, .ta-util').first().textContent()
  async function exportData(format) {
    const before = (await messages('save')).length
    await click('.save-wrap > button')
    await get('.save-wrap .popup button').filter({ hasText: format.toUpperCase() }).click()
    const saved = await messages('save')
    assert.equal(saved.length, before + 1)
    assert.equal(saved.at(-1).format, format)
    return saved.at(-1)
  }

  await page.goto(url)
  await awaitType('ready')
  await emit({ type: 'aliases', aliases: [alpha, beta] })
  await get('.overview').waitFor()
  await awaitType('recent')
  assert.equal(await get('.demo').count(), 0)
  assert.deepEqual(await messages('connect'), [])
  assert.deepEqual(await messages('history'), [])
  const old = frame(alpha, -3_600_000, 57)
  old.processes[0].framework = 'pytorch-autograd'
  await emit({ type: 'recent', host: alpha, ts: old.ts })
  await awaitType('history')
  const initialRequest = (await messages('history')).at(-1)
  assert.equal(initialRequest.end, old.ts)
  await emit({ type: 'history', id: initialRequest.id, host: alpha, done: true, lines: [JSON.stringify(old)] })
  await get('.stage canvas').waitFor()
  await get('.ta-lane').waitFor()
  assert.equal(await metric(), '57%')
  assert.equal(await lane(), '57%')
  assert.equal(await get('.workload b').textContent(), 'PyTorch')
  assert.equal(await get('.measured.historical').textContent(), 'History')
  assert.equal(await get('.live-indicator').textContent(), 'Paused')
  assert.deepEqual(await messages('connect'), [])
  assert.equal(await get('.host .online').count(),0)
  await click('.time-switch button:last-child')
  await get('.signal').first().waitFor()
  assert.equal(await lane(), '57%')
  await click('.time-switch button:first-child')
  await get('.ta-lane').waitFor()
  await click('.mode')
  pass('Desktop loads the last measured session offline and never auto-connects or fakes online status')
  await get('.demo').waitFor()
  assert.equal(await get('.host').filter({ hasText: alpha }).count(), 0)
  assert.deepEqual(await messages('connect'), [])
  assert.equal((await messages('history')).length, 1)
  assert.deepEqual(await messages('notify'), [])
  const demoExport = await exportData('json')
  assert.equal(demoExport.demo, true)
  const demoRows = JSON.parse(demoExport.text)
  assert.ok(demoRows.length && demoRows.every(s => s.demo && s.host !== alpha && s.host !== beta))
  pass('Explicit DEMO and export isolated from host aliases, history and notifications')

  await click('.mode')
  await get('.overview').waitFor()
  assert.deepEqual(await get('.host b').allTextContents(), [alpha, beta])
  await emit(sample(frame(alpha, -4500, 99)))
  assert.equal(await get('.overview-gpu').count(), 0)
  assert.deepEqual(await messages('connect'), [])
  pass('Switch to SSH does not connect or accept unsolicited samples')

  const first = frame(alpha, -2000, 69)
  const latest = frame(alpha, -1000, 91)
  for (const s of [first, frame(beta, -1000, 37, false)]) {
    await get('.overview section').filter({ hasText: s.host }).locator('.pill').click()
    assert.equal((await messages('connect')).at(-1).host, s.host)
    await emit(status(s.host, 'connecting'), status(s.host, 'online'), sample(s))
    await get('.training-activity').waitFor()
    assert.equal(await get('.measured').textContent(), 'SSH')
    assert.equal(await lane(), s.gpus[0].util + '%')
    await nav('overview')
  }
  assert.deepEqual((await messages('connect')).map(m => [m.host, m.interval]), [[alpha, 1], [beta, 1]])
  assert.equal(await get('.host .online').count(), 2)
  assert.match(await get('.overview h3').textContent(), /2 \/ 2 online/)
  assert.match((await messages('menu')).at(-1).detail, /2 online.*53%/)
  await shot('two-hosts')
  pass('Two explicit connections with independent samples and menu average')

  await hostButton(alpha).click()
  await awaitType('history')
  const request = (await messages('history')).at(-1)
  assert.equal(request.host, alpha)
  assert.equal(request.end - request.start, 300000)
  const oldest = frame(alpha, -21000, 14)
  oldest.gpus[0].memUsed = null
  oldest.processes = null
  const older = frame(alpha, -20000, 18)
  const packet = (id, host, row) => ({ type: 'history', id, host, lines: [JSON.stringify(row)] })
  await emit(
    packet(request.id - 1, alpha, frame(alpha, -5000, 3)),
    packet(request.id, beta, frame(beta, -5000, 4)),
    packet(request.id, alpha, oldest), packet(request.id, alpha, older),
    { type: 'history', id: request.id, host: alpha, done: true },
  )
  assert.equal(await metric(), '69%')
  await click('.toolbar [title="Pause display"]')
  await emit(sample(latest))
  assert.equal(await get('.live-indicator').textContent(), 'Paused')
  assert.equal(await hostButton(alpha).locator('strong').textContent(), '91%')
  assert.equal(await metric(), '69%')
  assert.equal(await lane(), '69%')
  assert.equal(await get('.mf-chip-tag span:last-child').first().innerText(), '69%')
  await shot('paused')
  await click('.live-button')
  assert.equal(await metric(), '91%')
  assert.equal(await lane(), '91%')
  pass('Pause freezes 3D, inspector and timeline while the collector accepts newer data')

  await nav('timeline')
  const json = await exportData('json')
  const csv = await exportData('csv')
  assert.equal(json.demo, false)
  assert.equal(csv.demo, false)
  const rows = JSON.parse(json.text)
  assert.deepEqual(rows.map(s => s.ts), [oldest, older, first, latest].map(s => s.ts))
  assert.deepEqual(rows.map(s => s.gpus[0].util), [14, 18, 69, 91])
  assert.ok(rows.every(s => s.host === alpha && !s.demo && !s.processes?.some(p => p.command)))
  assert.equal(rows[0].gpus[0].memUsed, null)
  assert.equal(rows[0].processes, null)
  assert.equal(csv.text.trim().split(/\r?\n/).length, rows.length + 1)
  assert.ok(csv.text.includes(alpha) && !csv.text.includes(beta))
  assert.ok(!csv.text.includes('do-not-export') && !json.text.includes('do-not-export'))
  pass('Chunked history ignores stale requests and other hosts. CSV and JSON redact commands')

  await click('.playback button[title="Start"]')
  assert.equal(await lane(), '14%')
  await nav('gpu')
  await get('.vx-gpus').waitFor()
  assert.equal(await get('.vx-gpus tbody td').nth(2).textContent(), '14')
  assert.match(await get('.vx-gpus tbody td').nth(3).textContent(), /—/)
  await nav('process')
  await get('.vx-empty').waitFor()
  assert.equal(await get('.vx-procs tbody tr').count(), 0)
  await nav('twin')
  assert.equal(await metric(), '14%')
  assert.match(await get('.inspector .metric strong').nth(1).textContent(), /—/)
  const signal = get('.ta-cells').first()
  const box = await signal.boundingBox()
  await signal.click({ position: { x: box.width * 5 / 6, y: 8 } })
  await get('.stage .state').waitFor()
  assert.equal(await get('.inspector .metric').count(), 0)
  assert.equal(await lane(), '—')
  await shot('history-gap')
  await click('.live-button')
  assert.equal(await metric(), '91%')
  pass('Historical nulls and missing intervals remain empty in all dependent views')

  await emit(status(alpha, 'error', 'TEST FIXTURE · simulated loss of transport'))
  await get('.live-indicator.down').waitFor()
  assert.equal(await get('.inspector .metric').count(), 0)
  assert.equal(await get('.stage canvas').count(), 0)
  assert.equal(await hostButton(alpha).locator('strong').count(), 0)
  assert.equal(await hostButton(beta).locator('strong').textContent(), '37%')
  await shot('disconnected')
  verify('Disconnected timeline does not label a prior sample as live', await lane(), '—')
  await emit(status(alpha, 'error', 'TEST FIXTURE · simulated retry'), status(alpha, 'connecting'))
  await emit(status(alpha, 'online'), sample(frame(alpha, 0, 26, false)))
  assert.equal(await metric(), '26%')
  const notices = await messages('notify')
  assert.equal(notices.length, 1)
  assert.equal(notices[0].host, alpha)
  assert.match(notices[0].body, /SSH disconnected/)
  pass('Recovery after transport failure does not report a false PID exit')
  await emit(sample(frame(alpha, 1000, 72)), sample(frame(alpha, 2000, 38, false)))
  const afterExit = await messages('notify')
  assert.equal(afterExit.length, 2)
  assert.ok(afterExit[1].body.includes(String(pid)))
  pass('Positive control for a real transition in successive known process lists')

  await click('.toolbar .pill')
  assert.equal((await messages('disconnect')).at(-1).host, alpha)
  await emit(status(alpha, 'offline'), sample(frame(alpha, 3000, 100)))
  assert.equal(await get('.inspector .metric').count(), 0)
  assert.equal(await hostButton(alpha).locator('strong').count(), 0)
  await page.clock.setFixedTime(time + 9000)
  await hostButton(beta).locator('.stale').waitFor()
  assert.equal(await hostButton(beta).locator('strong').count(), 0)
  pass('Explicit disconnect drops late samples and the stale timer clears idle transport data')

  await click('.mode')
  await get('.demo').waitFor()
  assert.deepEqual((await messages('disconnect')).map(m => m.host), [alpha, beta])
  await emit(sample(frame(beta, 9000, 99)), packet(request.id, alpha, latest))
  assert.equal(await get('.host').filter({ hasText: beta }).count(), 0)
  assert.equal((await messages('notify')).length, 2)
  await click('.mode')
  await get('.overview').waitFor()
  assert.equal(await get('.overview-gpu').count(), 0)
  assert.equal((await messages('connect')).length, 2)
  pass('DEMO closes active collectors and switching back does not reconnect')
  assert.deepEqual(failures, [])
  console.log('Chrome', browser.version(), '·', checks.length, 'groups passed · desktop stub only')
} finally {
  await browser?.close()
  await server?.close()
  await rm(cacheDir, { recursive: true, force: true })
}
