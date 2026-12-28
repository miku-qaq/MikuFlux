// Usage: node website/check.mjs [local preview URL]
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const base = new URL(process.argv[2] || 'http://127.0.0.1:8080/')
assert(['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Use a local preview server')
const release = JSON.parse(await readFile(new URL('./release.json', import.meta.url)))
const browser = await chromium.launch({ channel: 'chrome' })
try {
  for (const english of [false, true]) {
    const language = english ? 'en' : 'zh'
    const theme = english ? 'dark' : 'light'
    const context = await browser.newContext({
      viewport: { width: english ? 360 : 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      colorScheme: 'dark',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    const $ = (selector) => page.locator(selector).first()
    await page.goto(new URL('?lang=' + language, base).href, { waitUntil: 'networkidle' })
    assert.equal(await $('html').getAttribute('data-theme'), 'light')
    if (english) await $('[data-mode=dark]').tap()
    await page.reload({ waitUntil: 'networkidle' })
    assert.equal(await $('html').getAttribute('data-theme'), theme)
    assert.equal(await $('html').evaluate((el) => el.scrollWidth - innerWidth), 0)
    const chip = $('.art svg')
    assert(await chip.isVisible())
    assert.equal(await chip.locator('use[href="#mf-bank"]').count(), 6)
    assert.equal(await chip.evaluate((svg) => svg.getAnimations({ subtree: true }).length), 0)
    assert(await $('.rim-light').isHidden())
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await chip.locator('.beam').first().waitFor()
    // Check interpolation within a cycle, since a running animation can still be visually static.
    const offsets = await chip.locator('.beam').evaluateAll((beams) =>
      beams.map((beam) => {
        const [animation] = beam.getAnimations()
        const { delay, duration } = animation.effect.getTiming()
        animation.pause()
        return [0.2, 0.3].map((fraction) => {
          animation.currentTime = delay + duration * (1 + fraction)
          return parseFloat(getComputedStyle(beam).strokeDashoffset)
        })
      }),
    )
    assert.equal(offsets.length, 3)
    for (const [start, end] of offsets) assert(Math.abs(start - end - 10) < 0.01)
    await page.emulateMedia({ reducedMotion: 'reduce' })

    await $('.status-options button:nth-child(3)').tap()
    assert.equal(await $('.menu-reading span').textContent(), 'GPU 26%')
    await $('.menu-reading').tap()
    await $('#show-panel').tap()
    await $('.status-panel').evaluate((el) => el.decode())
    assert(
      (await $('.status-panel').getAttribute('src')).endsWith('status-' + language + '-' + theme + '.webp'),
    )

    await $('.screen').tap()
    await $('#zoom img').evaluate((el) => el.decode())
    for (const pressed of ['true', 'false']) {
      await $('.zoom-scroll').tap()
      assert.equal(await $('#zoom-size').getAttribute('aria-pressed'), pressed)
    }
    await page.keyboard.press('ArrowRight')
    assert.equal(await $('[data-view="1"]').getAttribute('aria-pressed'), 'true')
    await $('#zoom .dismiss').tap()

    const [download] = await Promise.all([page.waitForEvent('download'), $('.actions [data-download]').tap()])
    const bytes = await readFile(await download.path())
    assert.equal(createHash('sha256').update(bytes).digest('hex'), release.sha256)
    await $('#install').waitFor()
    await page.waitForLoadState('networkidle')
    const rejectNetwork = (route) => {
      errors.push('Unexpected network request during file check: ' + route.request().method())
      return route.abort()
    }
    await context.route('**/*', rejectNetwork)
    const altered = Buffer.from(bytes)
    altered[0] ^= 1
    for (const [buffer, state] of [
      [bytes, 'ok'],
      [altered, 'bad'],
      [bytes, 'ok'],
      [bytes.subarray(1), 'bad'],
    ]) {
      await $('#local-file').setInputFiles({
        name: 'MikuFlux.dmg',
        mimeType: 'application/octet-stream',
        buffer,
      })
      await $('.verify-file[data-state="' + state + '"]').waitFor()
    }
    await context.unroute('**/*', rejectNetwork)
    await $('#install .dismiss').tap()

    await $('.actions [data-try]').tap()
    await $('#demo-load').waitFor({ state: 'hidden' })
    const frame = page.frameLocator('#demo iframe')
    await frame.locator('canvas').first().waitFor({ state: 'attached' })
    assert.equal(await frame.locator('html').getAttribute('data-theme'), theme)
    await $('#demo-size').tap()
    assert.equal(await $('#pan-demo').getAttribute('aria-pressed'), 'true')
    await $('#interact').tap()
    assert.equal(await $('#demo iframe').evaluate((el) => el.inert), false)
    await $('#demo .dismiss').tap()
    await $('#demo iframe').waitFor({ state: 'detached' })
    assert.deepEqual(errors, [])
    await context.close()
    console.log(language, theme, 'passed')
  }
} finally {
  await browser.close()
}
