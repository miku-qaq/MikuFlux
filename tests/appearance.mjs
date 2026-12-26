// Production page, fresh browser profile and local DEMO data. No desktop bridge.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

const out = 'build/appearance'
await mkdir(out, { recursive: true })
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' })
page.setDefaultTimeout(10000)
const errors = [],
  observations = []
page.on('pageerror', (error) => errors.push(error.message))
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text())
})
const $ = (selector) => page.locator(selector)
const choose = (mode) => $('input[name=appearance][value=' + mode + ']').check()
const open = () => $('[data-prefs]').click()
const close = () => $('.modal header button').click()
const shot = (name) => page.screenshot({ path: out + '/' + name + '.png' })
const media = (colorScheme) => page.emulateMedia({ colorScheme })
const prefs = () => page.evaluate(() => JSON.parse(localStorage.getItem('mf-preferences')))
async function check(mode, theme, initial = false) {
  await page.waitForFunction(
    ([m, t]) => {
      const root = document.documentElement
      return (
        root.dataset.appearance === m &&
        root.dataset.theme === t &&
        getComputedStyle(root).colorScheme === t &&
        JSON.parse(localStorage.getItem('mf-preferences'))?.appearance === m
      )
    },
    [mode, theme],
  )
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  const observed = await page.evaluate(() => {
    const css = getComputedStyle(document.documentElement)
    return {
      mode: document.documentElement.dataset.appearance,
      theme: css.colorScheme,
      first: window.firstAppearance,
      background: css.backgroundColor,
      toolbar: getComputedStyle(document.querySelector('.toolbar')).backgroundColor,
      bar: getComputedStyle(document.querySelector('.minibars i')).backgroundColor,
    }
  })
  observations.push(observed)
  if (initial) assert.deepEqual(observed.first, [mode, theme])
  assert.equal(observed.theme, theme)
  assert.equal(observed.background, theme === 'light' ? 'rgb(245, 247, 249)' : 'rgb(11, 14, 18)')
  assert.equal(observed.toolbar, theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(15, 20, 25)')
  assert.notEqual(observed.bar, 'rgba(0, 0, 0, 0)')
}
try {
  await page.addInitScript(() => {
    // A profile saved by the previous version has no appearance key.
    if (!localStorage.getItem('mf-preferences')) {
      localStorage.setItem(
        'mf-preferences',
        JSON.stringify({ quality: 'low', hours: 72, rules: { pid: 4321 } }),
      )
    }
    const observe = new MutationObserver(() => {
      if (!document.documentElement?.dataset.theme) return
      const { appearance, theme } = document.documentElement.dataset
      window.firstAppearance = [appearance, theme]
      observe.disconnect()
    })
    observe.observe(document, { subtree: true, attributes: true, attributeFilter: ['data-theme'] })
  })
  await page.goto(server.resolvedUrls.local[0])
  await $('.mf-chip-tag').first().waitFor()
  await $('.preparing').waitFor({ state: 'detached' })
  await check('system', 'light', true)
  const old = await prefs()
  assert.deepEqual([old.hours, old.quality, old.rules.pid], [72, 'low', 4321])
  for (const [width, height] of [
    [1280, 800],
    [1512, 982],
    [1728, 1117],
    [1920, 1080],
    [760, 540],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(360)
    const leak = await page.evaluate(() =>
      ['.toolbar', '.time-head', '.controls', '.legend'].filter((s) => {
        const el = document.querySelector(s)
        return el.scrollWidth > el.clientWidth + 1
      }),
    )
    assert.deepEqual(leak, [])
    await shot('light-' + width)
    if (width === 760) {
      await open()
      await shot('small-settings')
      assert.ok(await $('.appearance').evaluate((el) => el.scrollWidth <= el.clientWidth))
      await close()
    }
  }
  console.log('PASS · old preferences, first paint and six light window sizes')
  await $('.signal')
    .nth(1)
    .click({ position: { x: 90, y: 8 } })
  if (!(await $('.inspector').count())) await $('.toolbar>button:last-child').click()
  await $('.gpu-title button').click()
  await $('.stage.focused').waitFor()
  await page.waitForTimeout(800)
  const frozen = () =>
    page.evaluate(() =>
      ['.toolbar time', '.gpu-title', '.metric strong', '.lane.active>span'].map(
        (sel) => document.querySelector(sel).innerText,
      ),
    )
  const state = await frozen()
  assert.match(state[1], /GPU 1/)
  await page.evaluate(() => {
    window.oldCanvas = document.querySelector('.stage canvas')
  })
  await media('dark')
  await check('system', 'dark')
  await open()
  assert.equal(await $('input[name=appearance]:focus').inputValue(), 'system')
  assert.deepEqual(await $('.appearance label').allTextContents(), ['白色', '黑色', '跟随系统'])
  await choose('light')
  await check('light', 'light')
  await media('light')
  await media('dark')
  await check('light', 'light')
  await page.keyboard.press('ArrowRight')
  await check('dark', 'dark')
  await media('light')
  await check('dark', 'dark')
  await page.keyboard.press('Escape')
  await $('.modal').waitFor({ state: 'detached' })
  assert.equal(await $('.stage.focused').count(), 1)
  assert.deepEqual(await frozen(), state)
  assert.ok(await page.evaluate(() => document.querySelector('.stage canvas') === window.oldCanvas))
  console.log('PASS · system changes, overrides, keyboard, paused cursor, GPU focus and WebGL canvas')
  await page.reload()
  await check('dark', 'dark', true)
  await open()
  await $('.modal select[aria-label="Language"]').selectOption('en')
  assert.deepEqual(await $('.appearance label').allTextContents(), ['Light', 'Dark', 'System'])
  await choose('light')
  await close()
  await media('dark')
  await page.reload()
  await check('light', 'light', true)
  assert.equal((await prefs()).lang, 'en')
  await open()
  await choose('system')
  await check('system', 'dark')
  await close()
  await page.reload()
  await check('system', 'dark', true)
  await media('light')
  await check('system', 'light')
  for (const name of ['overview', 'alerts', 'timeline']) {
    await $('[data-page=' + name + ']').click()
    await page.waitForTimeout(180)
    await shot(name + '-light')
  }
  const saved = await prefs()
  assert.deepEqual([saved.hours, saved.quality, saved.rules.pid], [72, 'low', 4321])
  assert.deepEqual(errors, [])
  console.log('PASS · Chinese/English, light, dark and system reload, persisted unrelated settings')
} finally {
  await writeFile(out + '/results.json', JSON.stringify({ observations, errors }, null, 2))
  await browser.close()
  await server.close()
}
