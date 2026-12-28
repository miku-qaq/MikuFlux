import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

const dir = 'build/step-ui'
await mkdir(dir, { recursive: true })
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' })
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
const $ = (selector) => page.locator(selector)
const host = 'step.invalid'
const base = Date.now()
const stepColumn = (step) => $('.st-columns [data-step="' + step + '"]')
const stamp = (ms) => new Date(ms).toTimeString().slice(0, 8)
const send = (event) => page.evaluate((e) => window.receive(e), event)
const shot = (name) => page.screenshot({ path: dir + '/' + name + '.png' })

// Adjacent polls overlap by a partial step. The extra loss point is metric-only.
function events(step) {
  return [
    { step, phase: 'forward', activeLayer: 0 },
    { step, phase: 'forward', activeLayer: 1 },
    { step, phase: 'backward', activeLayer: 1 },
    { step, phase: 'backward', activeLayer: 0 },
    { step, phase: 'optimizer' },
  ]
}
function frame(i, idle = false) {
  const ts = base + i * 2000
  const step = 31 + i
  const sample = {
    host,
    ts,
    remoteTs: ts,
    interval: 2,
    source: 'fixture',
    user: 'fixture',
    system: null,
    links: [],
    gpus: [
      {
        index: 2,
        vendor: 'NVIDIA',
        uuid: 'fixture-2',
        name: 'Fixture GPU',
        util: idle ? 0 : 40 + i,
        memUsed: idle ? 0 : 3500,
        memTotal: 12000,
        temp: 55,
        power: 120,
        powerLimit: 240,
        clock: 1350,
        memClock: 1100,
        ecc: 0,
        rx: 0,
        tx: 0,
        nvRx: null,
        nvTx: null,
        memUtil: 12,
      },
    ],
    processes: idle
      ? []
      : [
          {
            pid: 42,
            gpu: 2,
            user: 'fixture',
            name: 'python',
            command: null,
            elapsed: 30 + i,
            memory: 3000,
            framework: 'pytorch-autograd',
            observation: {
              scope: 'owner',
              started: 44,
              output: 'file',
              family: 'GPT',
              layers: 2,
              step,
              total: 100,
              loss: 50 - step,
              sm: 20 + i,
              smAt: ts - 100,
              logAt: ts - 200,
              phase: 'optimizer',
              series: Array.from({ length: i + 2 }, (_, j) => ({ step: 30 + j, loss: 20 - j })),
              events: [...(i ? events(step - 1).slice(-2) : []), ...events(step)],
            },
          },
        ],
  }
  return { type: 'sample', sample }
}
async function position(i) {
  await $('.jlp-strip[aria-valuenow="' + i + '"]').waitFor()
}
async function checkFrame(i) {
  assert.equal(await $('.toolbar time').innerText(), stamp(frame(i).sample.ts))
  assert.equal(await $('.mf-js-device strong').innerText(), 40 + i + '%')
  assert.equal(await $('.mf-js-process strong').innerText(), 20 + i + '%')
  assert.match(await $('.jt-source').innerText(), /PID 42/)
  assert.equal(await $('.jt-loss b').innerText(), String(19 - i))
}

try {
  // No desktop bridge or external hosts are involved.
  await page.addInitScript(() => {
    localStorage.setItem('mf-preferences', JSON.stringify({ reduced: false, animate: true }))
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
  await page.clock.install({ time: base - 30_000 })
  await page.goto(server.resolvedUrls.local[0])
  await page.waitForFunction(() => window.out.some((m) => m.type === 'ready'))
  await send({ type: 'aliases', aliases: [host] })
  await $('.overview section').filter({ hasText: host }).locator('.pill').click()
  await send(frame(0))
  await $('.jt-follow[aria-pressed="true"]').waitFor()
  await position(5)
  await page.clock.pauseAt(base)
  await checkFrame(0)

  // New records start after the two overlapping entries, not at the old prefix.
  await send(frame(1))
  await position(3)
  await $('.mf-job-scene[data-log-step="32"][data-stage="forward"]').waitFor()
  await page.clock.fastForward(450)
  await position(4)
  await $('.jlp-strip').press('Home')
  await position(1)
  await $('.jt-follow[aria-pressed="false"]').waitFor()
  await page.clock.fastForward(900)
  await position(1)
  await checkFrame(1)
  await send(frame(2))
  await position(7)
  await $('.mf-job-scene[data-log-step="33"][data-stage="optimizer"]').waitFor()
  assert.equal(await $('.st-columns button').count(), 4)
  assert.equal(await stepColumn(30).getAttribute('aria-disabled'), 'true')
  assert.equal(await stepColumn(31).getAttribute('data-events'), '5')
  assert.equal(await stepColumn(32).getAttribute('data-events'), '5')
  await checkFrame(2)
  await shot('steps')

  // The earlier step's best single frame must remain pinned even if another
  // sample arrives. Its later neighbours stay reachable in the held index.
  await stepColumn(31).click()
  await $('.mf-job-scene[data-log-step="31"][data-stage="forward"]').waitFor()
  await position(1)
  await checkFrame(0)
  assert.equal(await $('.jlp-play-step').getAttribute('aria-pressed'), 'true')
  assert.equal(await $('.live-indicator').innerText(), '已暂停')
  await $('.jlp-play-step').click()
  await send(frame(3))
  await page.clock.fastForward(1100)
  await position(1)
  await checkFrame(0)
  assert.equal(await $('.st-columns button').count(), 4)
  await $('.jlp-speed select').selectOption('4')
  await $('.jlp-play-step').click()
  for (const i of [2, 3, 4, 5]) {
    await page.clock.fastForward(250)
    await position(i)
  }
  assert.equal(await $('.jlp-play-step').getAttribute('aria-pressed'), 'false')
  await $('.jlp-play-step').click()
  await position(1)
  await checkFrame(0)
  assert.equal(await $('.st-columns button').count(), 4)
  await stepColumn(33).click()
  await position(3)
  await checkFrame(2)
  await $('.jlp-play-step').click()
  await $('.jlp-step select').selectOption('32')
  await position(1)
  await $('.jlp-play-step').click()
  await page.clock.fastForward(250)
  await position(2)
  await page.clock.fastForward(500)
  await position(2)
  await $('.mf-job-scene[data-log-step="32"][data-stage="optimizer"]').waitFor()
  await checkFrame(2)
  assert.equal(await $('.jlp-play').getAttribute('aria-pressed'), 'false')

  // The sequence skips metric-only Step 30, then jumps to the next
  // verified frame only after all five logged entries of Step 31.
  await $('.st-chain').click()
  await position(1)
  await checkFrame(0)
  for (const i of [2, 3, 4, 5]) {
    await page.clock.fastForward(250)
    await position(i)
  }
  await page.clock.fastForward(250)
  await checkFrame(1)
  await $('.mf-job-scene[data-log-step="32"][data-stage="forward"]').waitFor()
  await $('.st-chain').click()
  await page.clock.fastForward(1000)
  await position(3)
  assert.equal(await $('.st-chain').getAttribute('aria-pressed'), 'false')
  await checkFrame(1)

  // Ending this process exposes a local replay entry, without reconnecting.
  await $('.live-button').click()
  await $('.mf-job-scene[data-log-step="34"]').waitFor()
  await send(frame(4, true))
  await $('.resume-training').click()
  await $('.mf-job-scene[data-log-step="34"]').waitFor()
  await checkFrame(3)
  assert.equal(await $('.st-columns button').count(), 5)
  assert.equal(await page.evaluate(() => window.out.filter((m) => m.type === 'connect').length), 1)
  await page.setViewportSize({ width: 780, height: 620 })
  await page.clock.runFor(80)
  await shot('narrow')
  for (const selector of ['.jt-root', '.jlp', '.step-timeline']) {
    assert.ok(
      await $(selector).evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      selector + ' overflow',
    )
  }
  assert.deepEqual(errors, [])
  console.log('PASS log following, step selection, playback speed, hardware pinning and completed job review')
} catch (error) {
  await shot('error').catch(() => {})
  if (errors.length) console.error(errors)
  throw error
} finally {
  await browser.close()
  await server.close()
}
