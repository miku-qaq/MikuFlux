import { strict as assert } from 'node:assert'
import { preview } from 'vite'
import { chromium } from 'playwright-core'
import { readFile, mkdir } from 'node:fs/promises'
const sample = JSON.parse(await readFile('src/recordings/gloo-moe.json', 'utf8')).traceEvents
const dir = 'build/stream-ui'
await mkdir(dir, { recursive: true })
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' })
const $ = (s) => page.locator(s)
const host = 'worker.invalid'
const send = (event) => page.evaluate((e) => window.receive(e), event)
const posts = () => page.evaluate(() => window.out)
const errors = []
const shot = async (name) => {
  await page.mouse.move(2, 2)
  await page.waitForTimeout(180)
  await page.screenshot({ path: dir + '/' + name + '.png' })
}
try {
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.addInitScript(() => {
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
  await send({ type: 'aliases', aliases: [host, 'other.invalid'] })
  await $('[data-page=trace]').click()
  await $('.remote-entry').waitFor()
  await shot('start')
  await $('.moe-replay').click()
  await $('.fr-map').waitFor()
  await $('.tp-play').click()
  await $('.tp-graph').press('Home')
  await $('.fr-arcs g[data-remote=true]').first().press('Enter')
  await $('.vx-trace:visible').evaluate((e) => e.scrollTo(0, 0))
  assert.equal(await $('.fr-arcs g').count(), 8)
  assert.equal(await $('.fr-targets>div').count(), 4)
  assert.equal(await $('.fr-sources>div').count(), 2)
  assert.equal(await $('.fr-key strong').innerText(), '128')
  assert.equal(await $('.mf-trace-slot').count(), 2)
  assert.ok(Number(await $('.tp-graph').getAttribute('aria-valuenow')) > 0)
  assert.ok((await $('.fr-arcs [data-on=true]').count()) > 0)
  await shot('moe')
  await $('.mf-toggle').click()
  await $('.mf-analysis').scrollIntoViewIfNeeded()
  await shot('details')
  await $('.mf-toggle').click()
  assert.equal(await $('.loss-trend g').count(), 6)
  await $('.loss-trend g').nth(2).press('Enter')
  assert.match(await $('.fr-map select option').first().innerText(), /Step 3/)
  for (const kind of ['PP', 'TP']) {
    await $('.lab-example').selectOption(kind)
    await $('.ps-root').waitFor()
    assert.match(await $('.ps-title').innerText(), new RegExp(kind))
    await $('.tp-play').click()
    assert.ok((await $('.ps-call').count()) > 1)
    await $('.ps-call').first().press('Enter')
    await $('.vx-trace:visible').evaluate((e) => e.scrollTo(0, 0))
    await shot(kind.toLowerCase())
  }
  await $('.remote-entry').click()
  assert.equal(await $('.stream-start').isDisabled(), true)
  await $('.stream-panel select').first().selectOption(host)
  assert.ok(!(await posts()).some((m) => m.type === 'traceStart' || m.type === 'connect'))
  await shot('subscribe')
  await $('.save-recorder').click()
  assert.deepEqual(
    (await posts()).filter((m) => m.type === 'saveRecorder'),
    [{ type: 'saveRecorder' }],
  )
  await $('.stream-start').click()
  let request = (await posts()).find((m) => m.type === 'traceStart')
  const frame = (fields) => send({ type: 'traceStream', status: 'live', host, id: request.id, ...fields })
  assert.equal(request.host, host)
  await frame({ status: 'waiting', reason: 'missing' })
  await $('.stream-note').waitFor()
  assert.match(await $('.stream-note').innerText(), /等待/)
  const epoch = Date.now() - 900
  const events = sample.map((e) => ({ ...e, ts: epoch * 1000 + e.ts }))
  await frame({ host: 'other.invalid', events })
  await frame({ id: request.id + 1, events })
  assert.equal(await $('.stream-list').count(), 0)
  await frame({ events })
  await $('.stream-list').waitFor()
  assert.equal(await $('.stream-panel .mf-trace-slot').count(), 2)
  assert.equal(await $('.stream-panel .fr-key strong').innerText(), '128')
  await shot('live')
  await $('.stream-freeze').click()
  const graph = $('.stream-panel .tp-graph')
  const cursor = await graph.getAttribute('aria-valuenow')
  const later = events.map((e) => ({ ...e, ts: e.ts + 1000000, args: { ...e.args, run: 'second' } }))
  await frame({ events: later })
  assert.equal(await graph.getAttribute('aria-valuenow'), cursor)
  await $('.stream-export').click()
  const exported = JSON.parse((await posts()).filter((m) => m.type === 'save').at(-1).text)
  assert.deepEqual(exported.traceEvents, events)
  await $('.stream-resume').click()
  const run = $('select[aria-label="训练任务"]')
  await run.selectOption('run:moe-cpu')
  await frame({ events: later })
  assert.equal(await run.inputValue(), 'run:moe-cpu')
  await frame({ status: 'reset', reason: 'rotated' })
  assert.equal(await $('.stream-list').count(), 0)
  await frame({ events: later })
  assert.equal(await $('.stream-list').count(), 0, 'No fallthrough from evicted to unrelated run')
  await run.selectOption('')
  await $('.stream-list').waitFor()
  await $('.stream-stop').click()
  await frame({ events })
  assert.match(await $('.stream-panel .vx-source').innerText(), /已停止/)
  await $('.stream-start').click()
  request = (await posts()).filter((m) => m.type === 'traceStart').at(-1)
  await frame({ status: 'error', reason: 'auth' })
  await $('.stream-note[role=alert]').waitFor()
  assert.ok(await $('.stream-start').isEnabled())
  console.log(
    'PASS · measured MoE replay, explicit subscription, wrong host, stale request, lossless freeze, export, rotation, stopped feed and auth errors',
  )
  await page.setViewportSize({ width: 760, height: 620 })
  await page.emulateMedia({ colorScheme: 'light' })
  await $('.stream-start').click()
  request = (await posts()).filter((m) => m.type === 'traceStart').at(-1)
  await frame({ events, dropped: 5, reason: 'limited' })
  await $('.stream-list').waitFor()
  await shot('narrow')
  assert.ok(await $('.stream-panel').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  await $('[data-page=overview]').click()
  await page.waitForFunction(() => window.out.filter((m) => m.type === 'traceStop').length === 2)
  await page.setViewportSize({ width: 1440, height: 900 })
  await $('[data-page=trace]').click()
  assert.match(await $('.stream-panel .vx-source').innerText(), /已停止/)
  assert.equal((await posts()).filter((m) => m.type === 'traceStart').length, 3)
  assert.deepEqual(errors, [])
  console.log('PASS · narrow layout and automatic teardown on navigation, no reconnect')
  // Feed a previous same-host hardware sample. Local reception is offset by
  // nine seconds so a receipt-time join would give the wrong answer.
  await page.reload()
  await page.waitForFunction(() => out.some((m) => m.type === 'ready'))
  await send({ type: 'aliases', aliases: [host] })
  const row = {
    host,
    ts: epoch + 9000,
    remoteTs: epoch - 100,
    interval: 1,
    source: 'fixture',
    user: null,
    gpus: [
      {
        index: 0,
        name: 'Fixture',
        uuid: 'fixture-0',
        vendor: 'NVIDIA',
        util: 73,
        memUsed: 100,
        memTotal: 1000,
        temp: null,
        power: null,
        powerLimit: null,
        clock: null,
        memClock: null,
        ecc: null,
        rx: null,
        tx: null,
        nvRx: null,
        nvTx: null,
        memUtil: null,
      },
    ],
    system: null,
    processes: [],
    links: [],
  }
  const uuid = 'GPU-' + '01234567-89ab-cdef-0123-456789abcdef'
  row.gpus.push({ ...row.gpus[0], uuid, index: 1, util: 39 })
  await send({ type: 'recent', host, ts: row.ts })
  await page.waitForFunction(() => out.some((m) => m.type === 'history'))
  const history = (await posts()).find((m) => m.type === 'history')
  await send({ type: 'history', id: history.id, host, lines: [JSON.stringify(row)], done: true })
  await $('.mf-chip-tag').first().waitFor()
  await $('[data-page=trace]').click()
  await $('.remote-entry').click()
  await $('.stream-start').click()
  request = (await posts()).find((m) => m.type === 'traceStart')
  await frame({ events })
  await $('.stream-host button').waitFor()
  assert.match(await $('.stream-host').innerText(), /73%/)
  assert.doesNotMatch(await $('.stream-host button').innerText(), /UUID/)
  await frame({
    events: [
      {
        ...events[0],
        ts: epoch * 1000 + 100000,
        name: 'Final block',
        args: { run: 'moe-cpu', device: uuid, rank: 0 },
      },
    ],
  })
  await page.waitForFunction(() => document.querySelector('.stream-host button')?.innerText.includes('GPU 1'))
  await frame({ events: later })
  await $('.stream-host button').waitFor({ state: 'detached' })
  await $('select[aria-label="训练任务"]').selectOption('run:moe-cpu')
  await $('.stream-list button').first().click()
  assert.match(await $('.stream-host button').innerText(), /GPU 1/)
  await $('.stream-host button').click()
  await $('.mf-chip-tag').filter({ hasText: '39%' }).first().waitFor()
  assert.match(await $('.inspector .metric strong').first().innerText(), /39%/)
  assert.equal((await posts()).filter((m) => m.type === 'traceStop').length, 1)
  assert.ok(!(await posts()).some((m) => m.type === 'connect'))
  assert.deepEqual(errors, [])
  console.log(
    'PASS · use the original remote timestamp, reject stale hardware, open the exact recorded twin without implicitly connecting',
  )
} catch (e) {
  await shot('failure')
  console.log(errors)
  throw e
} finally {
  await browser.close()
  await server.close()
}
