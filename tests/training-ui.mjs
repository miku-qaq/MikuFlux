import { strict as assert } from 'node:assert'
import { gzipSync } from 'node:zlib'
import { readFile, mkdir } from 'node:fs/promises'
import { preview } from 'vite'
import { chromium } from 'playwright-core'

const result = JSON.parse(await readFile('build/training/steps.json', 'utf8'))
const dir = 'build/training'
await mkdir(dir, { recursive: true })
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' })
  page.setDefaultTimeout(6500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.addInitScript((recording) => {
    window.messages = []
    window.webkit = {
      messageHandlers: {
        desktop: {
          postMessage(m) {
            window.messages.push(m)
            if (m.type === 'trainLocal')
              queueMicrotask(() => window.receive({ type: 'training', id: m.id, result: recording }))
          },
        },
      },
    }
  }, result)
  await page.goto(server.resolvedUrls.local[0])
  const $ = (sel) => page.locator(sel)
  const trace = $('[data-page=trace]')
  await trace.click()
  await $('.local-train').click()
  const graph = $('.tp-graph')
  const position = () => graph.getAttribute('aria-valuenow')
  const canvas = $('.mf-trace-canvas canvas')
  await canvas.waitFor()
  assert.equal(await $('.tp-play').innerText(), '暂停')
  await $('.tp-play').click()
  assert.deepEqual(
    await $('.trace-loss b').allTextContents(),
    result.losses.map((v) => v.toFixed(4)),
  )
  assert.equal(await $('.mf-trace-slot').count(), 3)
  assert.equal(await $('.tp-phase').count(), 3)
  await $('.tp-phase').nth(1).click()
  await graph.press('ArrowRight')
  const paused = await position()
  assert.ok(Number(paused) > 0)
  assert.match(await $('.tp-phase[aria-current]').innerText(), /反向传播/)
  await page.mouse.move(2, 2)
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme })
    await $('.mf-trace-scene[data-surface=' + colorScheme + ']').waitFor()
    await page.waitForTimeout(200)
    await page.screenshot({ path: dir + '/' + colorScheme + '.png' })
  }
  await $('[data-page=overview]').click()
  await canvas.waitFor({ state: 'detached' })
  await trace.click()
  await canvas.waitFor()
  assert.equal(await position(), paused)
  assert.equal(await $('.tp-play').innerText(), '播放')
  await $('.mf-trace-slot').first().click()
  await $('.vx-events tr[data-selected=true]').waitFor({ state: 'attached' })
  await $('.vx-trace .vx-segment button').nth(1).click()
  assert.equal(await position(), paused)
  await page.getByRole('button', { name: '导出训练记录' }).click()
  const messages = await page.evaluate(() => window.messages)
  assert.deepEqual(JSON.parse(messages.find((m) => m.type === 'save').text), result)
  assert.equal(messages.filter((m) => m.type === 'trainLocal').length, 1)
  assert.ok(!messages.some((m) => m.type === 'connect' || m.type === 'notify'))
  await page.setViewportSize({ width: 760, height: 620 })
  await page.screenshot({ path: dir + '/narrow.png' })
  assert.ok(await $('.vx-trace').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  console.log('PASS · CPU training replay, 3D step groups, themes, retained cursor, inspection and export')
  const input = $('.vx-trace input[type=file]')
  const files = [0, 1].map((rank) => {
    const buffer = Buffer.from(
      JSON.stringify({
        rank,
        traceEvents: [
          {
            name: 'GEMM',
            cat: 'kernel',
            ph: 'X',
            ts: rank * 1e9,
            dur: 100 + rank,
            pid: 1,
            tid: 7,
            args: { device: rank },
          },
        ],
      }),
    )
    return {
      name: 'rank-' + rank + '.json' + (rank ? '.gz' : ''),
      mimeType: rank ? 'application/gzip' : 'application/json',
      buffer: rank ? gzipSync(buffer) : buffer,
    }
  })
  await input.setInputFiles(files)
  await $('.trace-files summary').click()
  assert.equal(await $('.trace-files tbody tr').count(), 2)
  for (let i = 0; i < 2; i++) {
    const cells = await $('.trace-files tbody tr').nth(i).locator('td').allTextContents()
    assert.deepEqual(cells.slice(1, 3), [String(i), String(i)])
    assert.ok(cells[3].includes(String(100 + i)))
  }
  await $('.trace-files tbody button').nth(1).click()
  const selected = $('select[aria-label="追踪文件"]')
  assert.equal(await selected.inputValue(), '1')
  await input.setInputFiles(Array.from({ length: 17 }, (_, i) => ({ ...files[0], name: i + '.json' })))
  await $('.vx-file-error').waitFor()
  assert.match(await $('.vx-file-error').innerText(), /16/)
  assert.equal(await selected.inputValue(), '1')
  await $('.vx-source button').click()
  await $('.training-start').waitFor()
  assert.equal(await graph.count(), 0)
  const perfetto = Buffer.from('0a1040e8075a0b48015807ba010447454d4d0a0940ac1b5a0448025807', 'hex')
  await input.setInputFiles([
    { name: 'tiny.pftrace', mimeType: 'application/octet-stream', buffer: perfetto },
    { name: 'same.perfetto-trace.gz', mimeType: 'application/gzip', buffer: gzipSync(perfetto) },
  ])
  await $('.trace-files summary').click()
  assert.equal(await $('.trace-files tbody tr').count(), 2)
  for (const cell of await $('.trace-files tbody tr td:nth-child(4)').allTextContents())
    assert.match(cell, /2.5 µs/)
  await $('.vx-events tbody tr button').first().click()
  assert.match(await $('.vx-event').innerText(), /Track 7/)
  console.log('PASS · Perfetto and compressed Perfetto in the file worker, selection preserves track IDs')
  const csv = [
    'Start (ns),Duration (ns),GrdX,BlkX,Device,Ctx,Strm,Name',
    '0,8000,1024,128,GPU (0),1,1,"gemm<float, int>"',
    '2000,9000,256,32,GPU (0),1,2,ncclDevKernel_AllGather',
  ].join('\n')
  await input.setInputFiles({
    name: 'run_cuda_gpu_trace.csv.gz',
    mimeType: 'application/gzip',
    buffer: gzipSync(csv),
  })
  const kernel = $('.vx-events tbody tr button').filter({ hasText: 'ncclDevKernel_AllGather' })
  await kernel.click()
  assert.match(await $('.vx-event').innerText(), /GPU \(0\)/)
  await input.setInputFiles({
    name: 'summary.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Time (%),Total Time (ns),Name\n80,200,GEMM'),
  })
  await $('.vx-file-error').waitFor()
  assert.match(await $('.vx-file-error').innerText(), /cuda_gpu_trace/)
  assert.equal(await kernel.count(), 1)
  console.log('PASS · CUDA trace CSV.GZ import, kernel selection and invalid summary isolation')
  assert.deepEqual(errors, [])
  console.log('PASS · independent rank traces, gzip, 16-file limit and preservation after failed import')
} finally {
  await browser.close()
  await server.close()
}
