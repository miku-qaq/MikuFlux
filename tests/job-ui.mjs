import { execFileSync } from 'node:child_process'
import { strict as assert } from 'node:assert'
import { preview } from 'vite'
import { chromium } from 'playwright-core'
import { mkdir } from 'node:fs/promises'
const dir = 'build/job-ui'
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
    // A rapid hide/show can be delivered in one batch. Keep normal browser
    // notifications too, so the paused camera still has to draw a fresh frame.
    const callbacks = new WeakMap()
    window.IntersectionObserver = class extends IntersectionObserver {
      constructor(callback, options) {
        super(callback, options)
        this.callback = callback
      }
      observe(target) {
        callbacks.set(target, this.callback)
        super.observe(target)
      }
    }
    window.toggleJobViewport = () => {
      const target = document.querySelector('.mf-js-canvas')
      callbacks.get(target)([
        { target, isIntersecting: false },
        { target, isIntersecting: true },
      ])
    }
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
  await $('.overview section').filter({ hasText: host }).locator('.pill').click()
  assert.equal((await posts()).find((e) => e.type === 'connect').jobHints, true)
  // Run the actual parsers against a synthetic training command and log, offline.
  const hints = JSON.parse(
    execFileSync('python3', [
      '-I',
      '-B',
      '-c',
      String.raw`
import runpy, json
api = runpy.run_path('native/observation.py')
cmd = ('python pretrain_gpt.py --model-type Qwen --num-layers 32 --hidden-size 3072 '
       '--num-attention-heads 24 --seq-length 4096 --tensor-model-parallel-size 2 '
       '--pipeline-model-parallel-size 1 --global-batch-size 256')
flags = api['observation_args'](('\0'.join(cmd.split()) + '\0').encode())
def row(i):
    line = 'iteration %d/2000 | learning rate: 1.0e-4 | lm loss: %.3f\n' % (220+i, 2.85-i*.061+(i%3)*.04)
    return dict(flags, **api['observation_log'](line.encode()))
print(json.dumps([row(i) for i in range(12)]))
`,
    ]),
  )
  const gpu = {
    index: 2,
    uuid: 'fixture-2',
    vendor: 'NVIDIA',
    name: 'Fixture GPU',
    util: 91,
    memUsed: 4000,
    memTotal: 12000,
    temp: 67,
    power: 111,
    powerLimit: 188,
    clock: 1000,
    memClock: 2000,
    ecc: 0,
    rx: 50,
    tx: 60,
    nvRx: null,
    nvTx: null,
    memUtil: 34,
  }
  const end = Date.now()
  await page.clock.setFixedTime(end)
  function frame(i, recycled = false) {
    const ts = end + (i - 47) * 1000
    const observation = recycled
      ? { scope: 'other', started: 55 }
      : {
          ...hints[Math.floor(i / 4)],
          scope: 'owner',
          started: 44,
          sm: 28 + ((i * 7) % 23),
          mem: 6 + (i % 9),
          cpu: 120 + (i % 13),
          smAt: ts - 600,
          logAt: ts - 400 - (i % 4) * 1000,
          output: 'file',
        }
    const process = {
      gpu: 2,
      pid: 42,
      name: 'python',
      user: recycled ? null : 'fixture',
      framework: 'pytorch-autograd',
      memory: 3456,
      elapsed: 122 + i,
      command: null,
      observation,
    }
    return {
      type: 'sample',
      sample: {
        host,
        interval: 1,
        source: 'fixture',
        user: 'fixture',
        ts,
        remoteTs: ts,
        gpus: [gpu],
        system: null,
        links: [],
        processes: [process],
      },
    }
  }
  await page.evaluate(
    (events) => events.forEach((e) => window.receive(e)),
    Array.from({ length: 48 }, (_, i) => frame(i)),
  )
  await $('.mf-js-canvas canvas').waitFor()
  await $('.mf-job-scene[data-layers="16"]').waitFor()
  assert.equal(await $('.mf-js-process strong').innerText(), '35%')
  assert.equal(await $('.mf-js-device strong').innerText(), '91%')
  assert.match(await $('.jt-head').innerText(), /Qwen/)
  assert.match(await $('.mf-js-process').innerText(), /32 层/)
  assert.match(await $('.jt-log strong').innerText(), /231 \/ 2000/)
  assert.equal(await $('.jt-loss b').innerText(), String(hints.at(-1).loss))
  assert.equal(await $('.jt-loss .jt-point').count(), 12)
  assert.equal(await $('.jt-sm .jt-point').count(), 48)
  assert.match(await $('.jt-meta').innerText(), /\d\d:\d\d:\d\d\.\d{3}/)
  assert.match(await $('.jt-rate').innerText(), /15 步/)
  await shot('model')
  await $('.jt-step-nav button').click()
  await page.waitForFunction(() => document.querySelector('.jt-log strong')?.innerText.includes('230 /'))
  await $('.live-button').click()
  await page.waitForFunction(() => document.querySelector('.jt-log strong')?.innerText.includes('231 /'))
  await $('.mf-js-toggle').click()
  await $('.mf-js-explore').waitFor()
  await $('.mf-js-explore button').last().click()
  await page.waitForTimeout(480)
  await shot('expanded')
  assert.equal(await $('.mf-job-scene').getAttribute('data-expanded'), 'true')
  await $('.mf-js-toggle').click()
  await $('[data-page=process]').click()
  const jobRow = $('.vx-procs tr[data-pid="42"][data-gpu="2"]')
  await jobRow.waitFor()
  await $('.vp-filter').selectOption('step')
  assert.match(await jobRow.innerText(), /Qwen/)
  assert.match(await jobRow.innerText(), /231/)
  await shot('process')
  await jobRow.locator('.vp-job').click()
  await $('.jt-log').waitFor()
  assert.match(await $('.jt-log strong').innerText(), /231 \/ 2000/)
  await page.setViewportSize({ width: 780, height: 620 })
  await shot('narrow')
  assert.ok(await $('.jt-root').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  await page.setViewportSize({ width: 1440, height: 900 })
  await $('.jt-loss .jt-point').nth(4).click({ force: true })
  await page.waitForFunction(() => document.querySelector('.jt-log strong')?.innerText.includes('224 /'))
  await $('.live-button').click()
  await page.waitForFunction(() => document.querySelector('.jt-log strong')?.innerText.includes('231 /'))
  await $('.save-wrap > button').click()
  await $('.save-wrap .popup button').filter({ hasText: 'JSON' }).click()
  const saved = (await posts()).filter((m) => m.type === 'save').at(-1)
  assert.ok(saved.text.includes('fixture-2'))
  assert.doesNotMatch(saved.text, /observation|Qwen|logAt/)
  const request = async (type) => (await posts()).filter((m) => m.type === type).at(-1)
  const first = end - 8640000
  const series = [0, 1, 2].map((n) => ({ ...frame(4 + n).sample, ts: first + n * 1000 }))
  const records = [
    { start: first, end: first + 2000, count: 3 },
    { start: first - 214000, end: first - 24000, count: 191 },
  ]
  await $('.records-open').click()
  await page.waitForFunction(() => window.out.some((m) => m.type === 'recordings'))
  const requestId = (await request('recordings')).id
  const batch = { type: 'recordings', host, id: requestId, windows: records, more: true }
  await send({ ...batch, id: requestId - 1 })
  await send({ ...batch, host: 'stale.invalid' })
  assert.equal(await $('.rl-row').count(), 0)
  await send(batch)
  await $('.rl-play').first().waitFor()
  await shot('recordings')
  await $('.rl footer button').last().click()
  await page.waitForFunction((id) => window.out.some((m) => m.type === 'recordings' && m.id > id), requestId)
  const older = await request('recordings')
  assert.equal(older.through, records.at(-1).start - 1)
  await send({
    ...batch,
    id: older.id,
    windows: [{ start: first - 300000, end: first - 300000, count: 1 }],
    more: false,
  })
  await $('.rl footer button').first().click()
  await page.waitForFunction((id) => window.out.some((m) => m.type === 'recordings' && m.id > id), older.id)
  await send({ ...batch, id: (await request('recordings')).id })
  await $('.rl-play').first().click()
  await page.waitForFunction((ts) => window.out.some((m) => m.type === 'history' && m.start === ts), first)
  const clip = await request('history')
  assert.equal(clip.end, first + 2000)
  const clipMessage = { type: 'history', id: clip.id, host }
  await send({
    ...clipMessage,
    lines: [
      '{',
      'null',
      JSON.stringify(frame(47).sample),
      JSON.stringify({ ...series[0], host: 'wrong' }),
      ...series.map((x) => JSON.stringify(x)),
    ],
    done: true,
  })
  await page.waitForFunction(() => document.querySelector('.live-indicator')?.innerText === '回放')
  await $('.toolbar button[title="暂停回放"]').click()
  const paused = await $('.toolbar time').innerText()
  await send(frame(47))
  await page.waitForTimeout(300)
  assert.equal(await $('.toolbar time').innerText(), paused)
  assert.equal(await $('.live-indicator').innerText(), '已暂停')
  assert.equal(await $('.measured').innerText(), '历史实测')
  await $('.toolbar button[title="播放历史"]').click()
  await page.waitForFunction(() => document.querySelector('.live-indicator')?.innerText === '回放')
  await page.waitForFunction(() => document.querySelector('.live-indicator')?.innerText === '已暂停')
  assert.match(await $('.jt-log strong').innerText(), /221 \/ 2000/)
  assert.equal(await $('.jt-sm .jt-point').count(), 3)
  assert.equal(await $('.measured').innerText(), '历史实测')
  assert.equal((await posts()).filter((e) => e.type === 'connect').length, 1)
  await page.evaluate(() => window.toggleJobViewport())
  const path = await $('.mf-js-device-lead path').getAttribute('d')
  await $('.mf-js-presets button').last().click()
  await page.waitForFunction(
    (previous) => document.querySelector('.mf-js-device-lead path')?.getAttribute('d') !== previous,
    path,
  )
  await $('[data-page=overview]').click()
  await $('.overview section').first().waitFor()
  assert.equal(await $('.measured').innerText(), '实测')
  assert.equal(await $('.live-indicator').innerText(), '实时')
  assert.equal(await $('.toolbar time').innerText(), await $('.overview section time').innerText())
  await $('[data-page=twin]').click()
  await $('.jt-log').waitFor()
  assert.match(await $('.jt-log strong').innerText(), /221 \/ 2000/)
  await $('[data-page=overview]').click()
  await $('.overview section header button').first().click()
  await page.waitForFunction(() => document.querySelector('.jt-log strong')?.innerText.includes('231 /'))
  assert.equal(await $('.live-indicator').innerText(), '实时')
  await send({ ...clipMessage, lines: [JSON.stringify(series[1])], done: true })
  assert.equal(await $('.jt-sm .jt-point').count(), 48)
  console.log('PASS indexed recording selection, isolation, playback, return to live and process navigation')
  // A missed frame should hide old readouts while preserving the camera.
  await send(frame(49, true))
  await $('.jt-missing').waitFor()
  const track = await $('.ta-cells').first().boundingBox()
  await page.mouse.click(track.x + track.width * (1 - 0.26 / 60), track.y + 8)
  await $('.jt-gap').waitFor()
  assert.equal(await $('.jt-detail').count(), 0)
  assert.equal(await $('.mf-js-process strong').isVisible(), false)
  await $('.live-button').click()
  await $('.jt-missing').waitFor()
  await $('.jt-bar select').selectOption({ index: 1 })
  await $('.jt-evidence').waitFor()
  assert.match(await $('.jt-evidence').innerText(), /其他账号/)
  assert.equal(await $('.jt-log, .jt-sm .jt-point, .mf-job-scene[data-layers]').count(), 0)
  assert.equal(await $('.mf-js-process strong').innerText(), '—')
  await $('.jt-board').click()
  await $('.job-shortcut').click()
  await $('.jt-root').waitFor()
  await $('button[title="设置"]').click()
  await $('[role=switch][aria-label="识别训练信息"]').click()
  await page.waitForFunction(() => window.out.some((m) => m.type === 'connect' && m.jobHints === false))
  assert.ok(!(await posts()).some((m) => m.type === 'traceStart'))
  assert.deepEqual(errors, [])
  console.log(
    'PASS automatic job twin, launch flags, deduplicated log, history, PID reuse, privacy and opt-out',
  )
} catch (e) {
  await shot('failure')
  throw e
} finally {
  await browser.close()
  await server.close()
}
