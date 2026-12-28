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
import json
from pathlib import Path
from types import SimpleNamespace
api = {'__name__': 'fixture'}
exec('\n'.join((Path('native') / f).read_text() for f in ['observation.py', 'nvml_driver.py', 'probe.py']), api)
cmd = ('python pretrain_gpt.py --model-type Qwen --num-layers 32 --hidden-size 3072 '
       '--num-attention-heads 24 --seq-length 4096 --tensor-model-parallel-size 2 '
       '--pipeline-model-parallel-size 1 --global-batch-size 256')
flags = api['observation_args'](('\0'.join(cmd.split()) + '\0').encode())
data = b'step=199 | loss=600\n'
def read(previous, i):
    meta = SimpleNamespace(st_size=len(data), st_dev=7, st_ino=42, st_mtime_ns=(900+i)*10**9)
    return api['log_snapshot'](data, meta, None, None, previous)
baseline = read(None, -21)
rows = []
for i in range(-20, 12):
    line = 'iteration %d/2000 | learning rate: 1.0e-4 | lm loss: %.3f\n' % (220+i, 2.85-i*.061+(i%3)*.04)
    data += line.encode()
    if i >= 0:
        baseline = read(baseline.cursor, i)
        rows.append(dict(flags, **baseline))
print(json.dumps(rows))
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
  // 20 steps written within the first poll interval have no associated GPU
  // timestamp. Inspect them without moving the shared hardware time cursor.
  const curve = $('.jsh-plot')
  assert.equal(await $('.jsh-dot').count(), 32)
  assert.equal(await $('.jsh-dot[data-step="199"]').count(), 0)
  const timeBefore = await $('.toolbar time').innerText()
  await curve.press('Home')
  assert.equal(await curve.getAttribute('aria-valuenow'), '200')
  await curve.press('ArrowRight')
  assert.equal(await curve.getAttribute('aria-valuenow'), '201')
  assert.equal(await $('.jsh-current [data-field=loss]').innerText(), String(hints.at(-1).series[1].loss))
  assert.equal(await $('.jsh-current [data-field=lr]').innerText(), '0.0001')
  assert.equal(await $('.toolbar time').innerText(), timeBefore)
  assert.equal(await $('.live-indicator').innerText(), '实时')
  await curve.press('Escape')
  assert.equal(await curve.getAttribute('aria-valuenow'), '231')
  await curve.blur()
  assert.equal(await $('.jt-sm .jt-point').count(), 48)
  assert.match(await $('.jt-meta').innerText(), /\d\d:\d\d:\d\d\.\d{3}/)
  assert.match(await $('.jt-rate').innerText(), /15 步/)
  await shot('model')
  await $('.jt-step-nav button').click()
  await page.waitForFunction(() => document.querySelector('.jt-log strong')?.innerText.includes('230 /'))
  assert.equal(await curve.getAttribute('aria-valuemax'), '230')
  assert.equal(await $('.jsh-dot[data-step="231"]').count(), 0)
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
  await $('.jt-loss .jt-point').nth(4).click()
  await page.waitForFunction(() => document.querySelector('.jt-log strong')?.innerText.includes('224 /'))
  await $('.live-button').click()
  await page.waitForFunction(() => document.querySelector('.jt-log strong')?.innerText.includes('231 /'))
  await $('.save-wrap > button').click()
  await $('.save-wrap .popup button').filter({ hasText: 'JSON' }).click()
  const saved = (await posts()).filter((m) => m.type === 'save').at(-1)
  assert.ok(saved.text.includes('fixture-2'))
  assert.doesNotMatch(saved.text, /observation|Qwen|logAt|"series"/)
  const request = async (type) => (await posts()).filter((m) => m.type === type).at(-1)
  const first = end - 8640000
  const series = [0, 1, 2].map((n) => ({ ...frame(4 + n).sample, ts: first + n * 1000 }))
  // An offline file can end with scalar metrics after its final phase.
  for (const s of series) {
    s.processes[0].observation.events = [
      { step: 220, phase: 'forward', activeLayer: 4 },
      { step: 220, phase: 'backward', activeLayer: 4 },
      { step: 220, phase: 'optimizer' },
    ]
  }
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
  const archivedTime = await $('.toolbar time').innerText()
  await $('.jlp-strip').press('Home')
  await $('.mf-job-scene[data-stage="forward"][data-recorded-sheet="2"][data-log-step="220"]').waitFor()
  assert.match(await $('.jt-log strong').innerText(), /221/)
  await $('.jlp-strip').press('End')
  await $('.mf-job-scene[data-stage="optimizer"]:not([data-recorded-sheet])').waitFor()
  assert.equal(await $('.toolbar time').innerText(), archivedTime)
  assert.equal(await $('.live-indicator').innerText(), '已暂停')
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
  assert.equal(await $('.jt-detail,.jlp').count(), 0)
  assert.equal(await $('.mf-js-process strong').isVisible(), false)
  await $('.live-button').click()
  await $('.jt-missing').waitFor()
  await $('.jt-bar select').selectOption({ index: 1 })
  await $('.jt-evidence').waitFor()
  assert.match(await $('.jt-evidence').innerText(), /其他账号/)
  assert.equal(await $('.jt-log, .jt-sm .jt-point, .mf-job-scene[data-layers], .jsh-plot').count(), 0)
  assert.equal(await $('.mf-js-process strong').innerText(), '—')
  // One process has an independent driver sample on a shared device. The
  // other has no SM reading. No readings from the previous PID incarnation.
  assert.equal(await $('.mf-jh-tracks .mf-jh-vram circle').count(), 1)
  assert.equal(await $('.mf-jh-tracks .mf-jh-sm circle').count(), 0)
  for (const i of [50, 51]) {
    const shared = frame(i, true)
    const base = shared.sample.processes[0]
    shared.sample.processes.push({
      ...base,
      pid: 43,
      memory: 810 + i,
      framework: null,
      observation: {
        scope: 'other',
        started: 61,
        sm: i - 50,
        smSource: 'nvml',
        smAt: shared.sample.remoteTs - 200,
      },
    })
    await send(shared)
  }
  await $('.jt-peer-list button[data-pid="43"]').click()
  await $('.jt-peer-list button[data-pid="43"][aria-current="true"]').waitFor()
  assert.equal(await $('.jt-peer-list button').count(), 2)
  assert.match(await $('.jt-meta').innerText(), /NVML/)
  assert.deepEqual(await $('.mf-jh-tracks output').allTextContents(), ['1%', '861 MiB'])
  assert.equal(await $('.mf-jh-tracks .mf-jh-sm circle').count(), 2)
  await shot('shared-device')
  const seekHistory = $('.mf-jh-tracks button')
  await seekHistory.press('Home')
  assert.deepEqual(await $('.mf-jh-tracks output').allTextContents(), ['0%', '860 MiB'])
  await seekHistory.press('Enter')
  await page.waitForFunction(() => document.querySelector('.mf-js-process strong')?.textContent === '0%')
  assert.equal(await $('.mf-js-device strong').innerText(), '91%')
  await $('.live-button').click()
  await $('.jt-peer-list button[data-pid="42"]').click()
  assert.equal(await $('.mf-js-process strong').innerText(), '—')
  await $('.jt-board').click()
  await $('.job-shortcut').click()
  await $('.jt-root').waitFor()
  // Two explicitly connected simulated hosts. Use the actual command and log
  // parser, including pseudonymization and zero-based indices.
  const peer = 'second.invalid'
  const jobs = JSON.parse(
    execFileSync('python3', [
      '-I',
      '-B',
      '-c',
      String.raw`
import runpy, json
api = runpy.run_path('native/observation.py')
def group(rank, phase):
    cmd = ('python train.py --run-id=experiment-20261227 --rank=%d --world-size=2 --tp=2' % rank)
    cfg = 'Model config Qwen2Config {"model_type":"qwen2","num_hidden_layers":32,"num_attention_heads":24}\n'
    line = '[rank%d]: step=98/220 | phase=%s | layer_idx=21 | loss=2.71\n' % (rank,phase)
    if rank == 1: line = line.replace('step=98/', 'step=94/')
    if phase == 'route':
        line = json.dumps(dict(step=98, event='moe_dispatch', rank=rank, expert_id=5, peer_rank=1, tokens=64)) + '\n'
    log = api['observation_log']((cfg + line).encode(), rank, 2)
    result = api['observation_args'](('\0'.join(cmd.split())+'\0').encode(), log.pop('config',None))
    result.update(log)
    if phase == 'backward':
        writes = [
            '[rank0]: step=97 | phase=forward | layer_idx=0',
            '[rank0]: step=97 | phase=backward | layer_idx=4',
            '[rank0]: step=97 | phase=optimizer',
            '[rank0]: step=98 | phase=forward | layer_idx=7',
            json.dumps(dict(step=98,event='moe_dispatch',rank=0,expert_id=5,peer_rank=1,tokens=64)),
            '[rank0]: step=98 | phase=forward | layer_idx=21',
            '[rank0]: step=98 | phase=backward | layer_idx=29',
            line,
        ]
        result['events'] = api['observation_history'](('\n'.join(writes)).encode(),rank,2)[1]
    return result
print(json.dumps([group(0,'forward'),group(0,'backward'),group(1,'forward'),group(0,'route')]))
`,
    ]),
  )
  assert.equal(jobs[0].config, true)
  assert.equal(jobs[0].runId, jobs[2].runId)
  assert.match(jobs[0].runId, /^[a-f0-9]{24}$/)
  await send({ type: 'aliases', aliases: [host, peer] })
  await $('[data-page=overview]').click()
  await $('.overview section').filter({ hasText: peer }).locator('.pill').click()
  function worker(i) {
    const v = frame(47)
    const s = v.sample
    s.host = i === 2 ? peer : host
    s.ts = s.remoteTs = end + 5000 + (i === 3 ? 2000 : i ? 1000 : 0)
    s.processes[0].pid = 74 + (i === 2 ? 1 : 0)
    s.processes[0].observation = {
      ...jobs[i],
      scope: 'owner',
      started: 134,
      output: 'file',
      smAt: s.ts - 200,
      logAt: s.ts - 300,
      sm: i === 2 ? 43 : 72,
    }
    return v
  }
  for (const i of [0, 1, 2]) await send(worker(i))
  await $('[data-page=overview]').click()
  await $('.overview section').filter({ hasText: host }).locator('header button').first().click()
  await $('.jg-group[data-state="joined"]').waitFor()
  assert.equal(await $('.jg-member').count(), 2)
  assert.match(await $('.jg-progress').innerText(), /2\/2/)
  assert.match(await $('.jg-spread').innerText(), /步差 4/)
  assert.match(await $('.jg-member[data-rank="1"] .jg-step').innerText(), /Δ -4/)
  assert.equal(await $('.jt-events button').count(), 2)
  await $('.mf-job-scene[data-recorded-sheet="10"][data-stage="backward"]').waitFor()
  const stripe = $('.jlp-strip')
  const logTime = await $('.toolbar time').innerText()
  assert.equal(await stripe.getAttribute('aria-valuemax'), '8')
  await stripe.press('Home')
  await $('.mf-job-scene[data-stage="forward"][data-recorded-sheet="0"][data-log-step="97"]').waitFor()
  await stripe.press('ArrowRight')
  await $('.mf-job-scene[data-stage="backward"][data-recorded-sheet="2"]').waitFor()
  await $('.jlp-strip [data-phase="route"]').click()
  await $('.mf-job-scene[data-stage="route"]:not([data-recorded-sheet])').waitFor()
  assert.match(await $('.mf-js-dispatch').innerText(), /R1 · E5/)
  assert.match(await $('.mf-js-dispatch button').getAttribute('title'), /second.invalid/)
  assert.match(await $('.jg-member[data-rank="0"] .jg-phase').innerText(), /反向 L22/)
  assert.match(await $('.jg-member[data-rank="1"] .jg-phase').innerText(), /前向 L22/)
  assert.match(await $('.jlp-entry').innerText(), /64 tokens/)
  assert.equal(await $('.jg-route').count(), 0)
  await shot('log-route')
  await $('.jlp-end').click()
  await $('.jlp-play').click()
  await $('.mf-job-scene[data-stage="forward"][data-recorded-sheet="0"]').waitFor()
  await $('.mf-job-scene[data-stage="backward"][data-recorded-sheet="2"]').waitFor()
  await $('.jlp-play').click()
  assert.equal(await $('.jlp-play').getAttribute('aria-pressed'), 'false')
  await stripe.press('Escape')
  assert.equal(await $('.toolbar time').innerText(), logTime)
  assert.equal(await $('.live-indicator').innerText(), '实时')
  assert.equal(await $('.mf-js-process strong').innerText(), '72%')
  await $('.mf-job-scene[data-stage="backward"][data-recorded-sheet="10"]').waitFor()
  await stripe.blur()
  await shot('log-order')
  await $('.mf-js-event').click()
  assert.match(await $('.mf-js-explore output').innerText(), /21–22/)
  await shot('rank-layer')
  await $('.jt-events button').last().click()
  await $('.mf-job-scene[data-stage="forward"]').waitFor()
  assert.equal(await $('.jlp').count(), 0)
  assert.equal(await $('.jg-member').count(), 1)
  await $('.live-button').click()
  await send(worker(3))
  await $('.jg-route').waitFor()
  assert.match(await $('.jg-route').innerText(), /64/)
  assert.equal(await $('.mf-js-event').count(), 0)
  await shot('expert-route')
  await $('button.jg-target[data-rank="1"]').click()
  await $('.jg-member[data-rank="1"][aria-current="true"]').waitFor()
  assert.match(await $('.jt-source').innerText(), /75/)
  await send({ type: 'status', host, status: 'error', retrying: true })
  await page.waitForFunction(() => document.querySelectorAll('.jg-member').length === 1)
  await shot('peer-departure')
  console.log(
    'PASS ordered log and route replay, hardware isolation, phase history, rank navigation and peer disconnect',
  )
  const pageRequest = await request('history')
  const transfer = { type: 'history', host: pageRequest.host, id: pageRequest.id }
  const discarded = worker(2).sample
  discarded.ts -= 50000
  await send({ ...transfer, lines: [JSON.stringify(discarded)] })
  await send({ ...transfer, failed: true })
  await page.getByText(/历史读取中断/).waitFor()
  await send({ ...transfer, done: true })
  assert.equal(await $('.jt-sm .jt-point').count(), 1)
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
