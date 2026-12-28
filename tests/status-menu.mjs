// The production UI talks to an in-memory desktop bridge. Never start SSH or a native window.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

const a = 'compute-a.invalid'
const b = 'compute-b.invalid'
const offline = 'unused.invalid'
const now = Date.now()
function frame(host, ts, values, processes = []) {
  return {
    host,
    ts,
    remoteTs: ts,
    interval: 1,
    source: 'fixture',
    user: 'private-owner',
    system: null,
    links: [],
    processes,
    gpus: values.map((util, index) => ({
      index,
      util,
      vendor: 'NVIDIA',
      name: host === a ? 'NVIDIA A100' : 'NVIDIA H100',
      uuid: 'private-uuid-' + host + index,
      memUsed: util ? 2048 : 0,
      memTotal: 16000,
      memUtil: null,
      temp: 45,
      power: 60,
      powerLimit: 300,
      clock: 1200,
      memClock: 1900,
      rx: 0,
      tx: 0,
      nvRx: null,
      nvTx: null,
      ecc: null,
    })),
  }
}
function task(step, ts, util) {
  return frame(
    a,
    ts,
    [0, util],
    [
      {
        pid: 42,
        gpu: 1,
        name: 'python',
        user: 'private-owner',
        command: 'private-command',
        memory: 1700,
        elapsed: 10,
        framework: 'pytorch-autograd',
        observation: {
          scope: 'owner',
          started: 37,
          family: 'GPT',
          layers: 8,
          step,
          loss: 0.142,
          output: 'file',
          logAt: ts - 50,
        },
      },
    ],
  )
}

const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const url = server.resolvedUrls.local[0]
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === new URL(url).origin) return route.continue()
    errors.push('Blocked non-local request')
    return route.abort()
  })
  await page.clock.setFixedTime(now)
  await page.addInitScript(() => {
    localStorage.setItem('mf-preferences', JSON.stringify({ lang: 'en', quality: 'low', animate: false }))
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
  const emit = (event) =>
    page.evaluate(async (e) => {
      window.receive(e)
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }, event)
  const sample = (sample) => emit({ type: 'sample', sample })
  const navigate = (page, host) => emit({ type: 'navigate', page, ...(host ? { host } : {}) })
  const menu = async (expected) => {
    const last = (await messages('menu')).at(-1)
    for (const [key, value] of Object.entries(expected)) assert.equal(last[key], value, key)
    return (host) => last.hosts.find((row) => row.name === host)
  }
  const checkPage = async (name) => {
    await $('[data-page="' + name + '"][aria-current="page"]').waitFor()
    await menu({ page: name })
  }

  await page.goto(url)
  await page.waitForFunction(() => window.out.some((m) => m.type === 'ready'))
  await emit({ type: 'aliases', aliases: [a, b, offline] })
  await menu({ demo: false, online: 0, devices: 0, idle: null, util: null, alerts: 0 })
  for (const s of [task(126, now - 1000, 60), frame(b, now - 1000, [90], null)]) {
    await $('.overview section').filter({ hasText: s.host }).locator('.pill').click()
    await sample(s)
    await navigate('overview')
  }
  // The fleet average weights devices, not hosts. Missing process lists do not prove idleness.
  const row = await menu({ online: 2, devices: 3, idle: null, util: 50 })
  assert.equal(row(offline), undefined)
  assert.equal(row(a).idle, 1)
  assert.equal(row(a).util, 30)
  assert.match(row(a).model, /A100/)
  assert.match(row(a).job, /GPT.*Step 126.*Loss 0\.142/)
  assert.equal(row(b).idle, null)
  await sample(frame(b, now, [90]))
  await menu({ idle: 1 })
  const count = (await messages('menu')).length
  await sample(frame(b, now + 1000, [90]))
  assert.equal((await messages('menu')).length, count, 'Identical menu data should not trigger redraws')

  // A menu click on a host takes us to its current task even from the same host's archive.
  await navigate('twin', a)
  await $('.jt-log strong').first().waitFor()
  await navigate('recordings')
  await $('dialog.rl[open]').waitFor()
  const request = (await messages('recordings')).at(-1)
  assert.equal(request.host, a)
  const old = task(12, now - 60_000, 12)
  await emit({ ...request, windows: [{ start: old.ts, end: old.ts, count: 1 }], more: false })
  await $('.rl-inspect').click()
  await page.waitForFunction((ts) => window.out.some((m) => m.type === 'history' && m.end === ts), old.ts)
  const history = (await messages('history')).at(-1)
  await emit({ ...history, lines: [JSON.stringify(old)], done: true })
  await $('.measured.historical').waitFor()
  await sample(task(127, now, 75))
  assert.equal(await $('.jt-log strong').first().innerText(), 'Step 12')
  assert.match((await menu({ selected: a, util: 55 }))(a).job, /Step 127/)
  await navigate('twin', a)
  await $('.measured.historical').waitFor({ state: 'detached' })
  assert.equal(await $('.live-indicator').innerText(), 'Live')
  assert.equal(await $('.jt-log strong').first().innerText(), 'Step 127')
  assert.equal(await $('.mf-js-device strong').innerText(), '75%')

  // Native commands share one modal surface and the same navigation state as the sidebar.
  await navigate('recordings')
  await emit({ type: 'settings' })
  await $('dialog.modal-bg[open]').waitFor()
  assert.equal(await $('dialog[open]').count(), 1)
  await $('select[aria-label="Language"]').selectOption('zh')
  await page.waitForFunction(() => document.documentElement.lang === 'zh-CN')
  assert.match((await menu({}))(a).job, /第 127 步/)
  for (const name of ['gpu', 'process', 'timeline', 'trace', 'alerts', 'twin', 'overview']) {
    await navigate(name)
    await checkPage(name)
    assert.equal(await $('dialog[open]').count(), 0)
  }
  await emit({ type: 'status', host: a, status: 'error', error: 'private-error' })
  const after = await menu({ online: 1, devices: 1, util: 90, alerts: 1 })
  assert.equal(after(a).status, 'error')
  assert.equal(after(a).job, undefined)
  assert.equal(after(a).util, null)
  for (const host of [a, offline, 'foreign.invalid']) await navigate('twin', host)
  await navigate('gpu', b)
  await navigate('not-a-page')
  await checkPage('overview')
  assert.doesNotMatch(JSON.stringify(await messages('menu')), /private-/)

  await page.clock.setFixedTime(now + 10_000)
  await $('.host .stale').waitFor()
  await navigate('twin', b)
  await checkPage('overview')
  const stale = await menu({ online: 0, util: null, idle: null })
  assert.equal(stale(b).status, 'stale')
  assert.equal(stale(b).util, null)
  await sample(frame(b, now + 10_000, [65]))
  await menu({ online: 1, util: 65 })

  await $('.mode').click()
  await $('.demo').waitFor()
  await navigate('twin', b)
  await navigate('recordings')
  const demo = await menu({ demo: true, alerts: 0 })
  assert.equal(demo(a), undefined)
  assert.equal(demo(b), undefined)
  assert.equal(await $('dialog[open]').count(), 0)
  await $('.mode').click()
  await $('.overview').waitFor()
  await menu({ demo: false, online: 0, util: null })
  assert.deepEqual(
    (await messages('connect')).map((m) => m.host),
    [a, b],
  )
  assert.deepEqual(errors, [])
  console.log('PASS native menu fleet readings, live training, archive exit, navigation and DEMO isolation')
} finally {
  await browser?.close()
  await server.close()
}
