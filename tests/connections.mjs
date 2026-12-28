// Synthetic desktop messages only. No native process, user preferences, SSH or remote requests.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

const output = 'build/connections'
await mkdir(output, { recursive: true })
const aliases = Array.from({ length: 10 }, (_, i) => 'compute-' + String(i + 1).padStart(2, '0') + '.invalid')
const [a, b, c, d] = aliases
const absent = 'removed.invalid'
const now = Date.now()
const status = (host, status, retrying = false) => ({ type: 'status', host, status, retrying })
const sample = (host, ts = now) => ({
  type: 'sample',
  sample: {
    host,
    ts,
    remoteTs: ts,
    interval: 2,
    source: 'fixture',
    links: [],
    processes: [],
    system: null,
    gpus: [
      {
        index: 0,
        name: 'NVIDIA A100',
        uuid: 'GPU-test-' + host,
        vendor: 'NVIDIA',
        util: 45,
        memUsed: 3500,
        memTotal: 40000,
        temp: 49,
        power: 85,
      },
    ],
  },
})
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const url = server.resolvedUrls.local[0]
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === new URL(url).origin) return route.continue()
    errors.push('Non-local request')
    return route.abort()
  })
  await page.clock.setFixedTime(now)
  await page.addInitScript(() => {
    localStorage.setItem(
      'mf-preferences',
      JSON.stringify({
        lang: 'zh',
        quality: 'low',
        animate: false,
        interval: 2,
        jobHints: false,
      }),
    )
    window.out = []
    window.webkit = {
      messageHandlers: {
        desktop: {
          postMessage(m) {
            window.out.push(structuredClone(m))
          },
        },
      },
    }
  })
  const $ = (selector) => page.locator(selector)
  const messages = (type) => page.evaluate((type) => window.out.filter((m) => m.type === type), type)
  const names = async (type = 'connect') => (await messages(type)).map((m) => m.host)
  const emit = (...events) =>
    page.evaluate(async (events) => {
      for (const event of events) window.receive(event)
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }, events)
  const start = async (settings = {}, lang = 'zh') => {
    await page.goto(url + '?lang=' + lang)
    await page.waitForFunction(() => window.out.some((m) => m.type === 'ready'))
    await emit({ type: 'aliases', aliases, ...settings })
    await $('.overview [data-auto-reconnect]').waitFor()
  }
  const shot = async (name) => {
    const overflow = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '.overview, .modal, [data-connect-all], [data-connect-restore], [data-connect-cancel]',
        ),
      ]
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.className),
    )
    assert.deepEqual(overflow, [], name + ' overflow')
    await page.screenshot({ path: output + '/' + name + '.png' })
  }
  const row = (name) => $('.overview section').filter({ hasText: name }).locator('.pill')
  const all = $('.overview [data-connect-all]')
  const restore = $('.overview [data-connect-restore]')
  const cancel = $('.overview [data-connect-cancel]')
  const toggle = $('.overview [data-auto-reconnect]')
  const settings = async () => {
    await emit({ type: 'settings' })
    await $('.modal [data-auto-reconnect]').waitFor()
    await $('.modal [data-remembered] summary').click()
  }
  const saved = () =>
    $('.modal [data-forget-host]').evaluateAll((buttons) => buttons.map((el) => el.dataset.forgetHost).sort())
  const overview = async () => {
    await emit({ type: 'navigate', page: 'overview' })
    await $('.overview').waitFor()
  }

  // Older bridge versions and empty saved sets never imply "all".
  await start()
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  assert.deepEqual(await names(), [])
  await start({ remembered: [], autoReconnect: true })
  assert.deepEqual(await names(), [])
  await start({ remembered: [a], autoReconnect: 'false' })
  assert.deepEqual(await names(), [], 'A malformed preference cannot opt into SSH')
  await start({ remembered: [a, b, absent], autoReconnect: false })
  await shot('overview-zh')
  await toggle.click()
  await emit()
  assert.deepEqual(await messages('autoReconnect'), [{ type: 'autoReconnect', enabled: true }])
  assert.deepEqual(await names(), [], 'Changing the next-launch preference must not dial now')
  await restore.click()
  await emit()
  assert.deepEqual((await names()).sort(), [a, b])
  assert.ok((await messages('connect')).every((m) => m.interval === 2 && m.jobHints === false))
  await cancel.click()
  await emit()
  assert.deepEqual((await names('disconnect')).sort(), [a, b])
  assert.ok((await messages('disconnect')).every((m) => m.preserveMemory === true))
  assert.ok(await restore.isEnabled(), 'Batch cancellation should preserve the restore list')
  await settings()
  assert.deepEqual(await saved(), [a, b])
  assert.equal(await $('.modal [data-auto-reconnect]').getAttribute('aria-checked'), 'true')
  await $('.modal [data-auto-reconnect]').click()
  await overview()
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  assert.equal((await messages('autoReconnect')).at(-1).enabled, false)

  // A user who starts in an offline recording can restore the last fleet
  // without choosing a new machine or promoting "restore" to "connect all".
  await start({ remembered: [a, b], autoReconnect: false })
  await emit({ type: 'recent', host: d, ts: now - 60000 })
  await $('.quick-restore').click()
  await emit()
  await $('.overview').waitFor()
  assert.deepEqual(await names(), [a, b])
  await emit(sample(a), sample(b))
  await row(a).click()
  await settings()
  assert.deepEqual(await saved(), [b])

  // Auto-restore happens once per launch. A delayed recording, repeated aliases,
  // newly added hosts and switching out of demo must not start another attempt.
  const auto = { remembered: [a, a, b, absent], autoReconnect: true }
  await start(auto)
  assert.deepEqual((await names()).sort(), [a, b])
  assert.deepEqual(await messages('recent'), [], 'Restore does not race the offline history request')
  await emit(status(a, 'error'), sample(b), { type: 'recent', host: d, ts: now - 60000 })
  await $('.overview').waitFor()
  await emit({ type: 'aliases', aliases, ...auto, remembered: [a, b, c] })
  assert.deepEqual((await names()).sort(), [a, b])
  assert.equal(await $('.measured.historical').count(), 0)
  await $('.mode').click()
  await $('.demo').waitFor()
  assert.equal(await $('[data-connect-all], [data-auto-reconnect]').count(), 0)
  await emit({ type: 'aliases', aliases, ...auto }, sample(b))
  await $('.mode').click()
  await $('.overview').waitFor()
  assert.deepEqual((await names()).sort(), [a, b])
  console.log(
    'PASS explicit restore, opt-in startup, current aliases, late history, repeat delivery and demo isolation',
  )

  // Forgetting a saved host that is still queued for startup must withdraw
  // its pending attempt, otherwise its first sample could save it again.
  const five = aliases.slice(0, 5)
  await start({ remembered: five, autoReconnect: true })
  const firstThree = await names()
  assert.equal(firstThree.length, 3)
  const [withdrawn, next] = five.filter((host) => !firstThree.includes(host))
  await settings()
  await $('.modal [data-forget-host="' + withdrawn + '"]').click()
  await emit()
  assert.deepEqual(
    await saved(),
    five.filter((host) => host !== withdrawn),
  )
  assert.deepEqual(await names('forgetHost'), [withdrawn])
  await overview()
  await emit(...firstThree.map((host) => sample(host)))
  assert.deepEqual(await names(), [...firstThree, next])
  await emit(sample(next))
  await all.waitFor()
  assert.deepEqual(await names('disconnect'), [])
  assert.equal(await $('.overview .online').count(), 4)

  // Keep one online host and one unrelated manual handshake. Slots for the
  // batch are released by a sample or failure, never by an early online event.
  await start()
  await row(a).click()
  await emit(sample(a))
  await overview()
  await row(b).click()
  await overview()
  await all.click()
  await emit()
  let attempted = await names()
  assert.deepEqual(attempted.slice(0, 2), [a, b])
  assert.equal(attempted.length, 5)
  assert.equal(new Set(attempted).size, 5)
  const [success, rejected, pending] = attempted.slice(2)
  await emit(status(success, 'online'))
  assert.deepEqual(await names(), attempted)
  await emit(sample(success))
  assert.equal((await names()).length, 6)
  await emit(status(rejected, 'error'))
  attempted = await names()
  assert.equal(attempted.length, 7)
  assert.equal(new Set(attempted).size, 7)
  await shot('pending-zh')
  const queued = aliases.find((host) => !attempted.includes(host))
  await row(queued).click()
  await emit()
  assert.deepEqual(await names('disconnect'), [])
  await cancel.click()
  await emit(sample(pending), sample(queued))
  assert.deepEqual((await names('disconnect')).sort(), [pending, ...attempted.slice(5)].sort())
  assert.deepEqual(await names(), attempted)
  assert.equal(await $('.overview .online').count(), 2)
  await settings()
  assert.deepEqual(await saved(), [a, success].sort())
  await shot('preferences-zh')
  const priorRemovals = await names('forgetHost')
  await $('.modal [data-forget-host="' + success + '"]').click()
  await emit(sample(success, now + 2000))
  assert.deepEqual(await saved(), [a])
  assert.deepEqual(await names('forgetHost'), [...priorRemovals, success])
  await overview()
  assert.equal(await $('.overview .online').count(), 2, 'Forgetting must not disconnect a live session')
  await row(success).click()
  await row(success).click()
  await emit(sample(success, now + 4000))
  await overview()
  await row(a).click()
  await settings()
  assert.deepEqual(await saved(), [success], 'A fresh successful session can be remembered again')
  console.log(
    'PASS bounded batch slots, cancellation isolation, verified first sample, forget and manual reconnect',
  )

  // Finish a whole batch. An independent retry belongs to the collector,
  // and aliases removed from the config while waiting must not be dialed.
  await start()
  await row(a).click()
  await emit(status(a, 'error', true))
  await overview()
  await all.click()
  await emit()
  const started = await names()
  assert.equal(started.length, 4)
  const removed = aliases.find((host) => !started.includes(host))
  const remaining = aliases.filter((host) => host !== removed)
  await emit({ type: 'aliases', aliases: remaining, remembered: [], autoReconnect: false })
  for (let i = 1; i < remaining.length; i++) {
    const inFlight = await names()
    assert.equal(inFlight.length, Math.min(i + 3, remaining.length))
    await emit(sample(inFlight[i]))
  }
  assert.deepEqual((await names()).sort(), remaining)
  await all.waitFor()
  assert.equal(await all.isDisabled(), true)
  assert.equal(await $('.overview .online').count(), remaining.length - 1)
  assert.deepEqual(await names('disconnect'), [])
  console.log('PASS complete batch, independent retry and queued alias removal')

  await page.setViewportSize({ width: 760, height: 540 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await start({ autoReconnect: false, remembered: [a, b] }, 'en')
  await shot('overview-en-narrow')
  await settings()
  await $('.modal [data-remembered]').scrollIntoViewIfNeeded()
  await shot('preferences-en-narrow')
  await overview()
  await all.click()
  await emit()
  await shot('pending-en-narrow')
  await $('.mode').click()
  await $('.demo').waitFor()
  await emit(sample(a), status(b, 'error'))
  assert.equal((await names()).length, 3, 'Entering demo must clear the waiting queue')
  assert.deepEqual((await names('disconnect')).sort(), (await names()).sort())
  assert.deepEqual(errors, [])
  console.log('PASS narrow English controls and cancelling queued work on demo switch')
} finally {
  await browser?.close()
  await server.close()
}
