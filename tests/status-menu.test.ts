import { test } from 'node:test'
import assert from 'node:assert/strict'
import { statusMenu } from '../src/statusMenu.ts'
import { demoSample } from '../src/demo.ts'
import type { Host, Observation, Sample } from '../src/types.ts'

const state = { demo: false, lang: 'en', selected: '', page: 'twin', alerts: 3 } as const
function host(name: string, loads: (number | null)[]): Host & { sample: Sample } {
  const sample = demoSample(name, loads.length, 'idle', 2000)
  delete sample.demo
  sample.remoteTs = sample.ts
  for (const [index, g] of sample.gpus.entries()) {
    g.util = loads[index]
    g.name = 'NVIDIA Tesla V100'
  }
  return { name, status: 'online', sample }
}

function worker(extra: Partial<Observation> = {}) {
  const h = host('worker', [65])
  h.sample.processes = [
    {
      pid: 700,
      gpu: 0,
      name: 'private-name',
      command: 'private-command',
      elapsed: 1,
      user: 'private-user',
      memory: 1234,
      framework: 'pytorch',
      observation: {
        started: 101,
        scope: 'owner',
        family: 'GPT',
        output: 'file',
        logAt: 1900,
        step: 42,
        loss: 0.0142,
        ...extra,
      },
    },
  ]
  return h
}

test('Native menu averages per measured device and requires a complete process table for idle counts', () => {
  const first = host('first', [0, 20, 60])
  const second = host('second', [100])
  first.sample.gpus[2].name = 'NVIDIA A100'
  const summary = statusMenu([first, second], state)
  assert.equal(summary.devices, 4)
  assert.equal(summary.util, 45)
  assert.equal(summary.idle, 1)
  assert.deepEqual(summary.hosts[0], {
    name: 'first',
    status: 'online',
    devices: 3,
    idle: 1,
    util: 27,
    model: 'V100 / A100',
  })
  second.sample.processes = null
  second.sample.gpus[0].util = null
  const partial = statusMenu([first, second], state)
  assert.equal(partial.online, 2)
  assert.equal(partial.idle, null)
  assert.equal(partial.util, 27)
  assert.equal(partial.hosts[1].util, null)
  assert.equal(partial.hosts[1].idle, null)
  const unavailable = statusMenu([], state)
  assert.equal(unavailable.idle, null)
  assert.equal(unavailable.util, null)
})

test('Offline aliases stay out of the menu and stale or incomplete connections never display old data', () => {
  const rows: Host[] = [
    { name: 'private-unused', status: 'offline' },
    { name: 'pending', status: 'online' },
    { ...worker(), status: 'stale' },
    { name: 'failed', status: 'error', error: 'private-error' },
    { name: 'focus', status: 'offline' },
  ]
  const result = statusMenu(rows, { ...state, selected: 'focus' })
  assert.equal(result.online, 0)
  assert.equal(result.devices, 0)
  assert.deepEqual(
    result.hosts.map((h) => h.status),
    ['offline', 'connecting', 'stale', 'error'],
  )
  assert.doesNotMatch(JSON.stringify(result), /private|GPT|V100/)
  assert.ok(result.hosts.every((h) => h.util === null && h.idle === null && !h.job))
})

test('Native menu mirrors the automatic task and discloses progress only for a verified log', () => {
  const read = (extra: Partial<Observation>) => statusMenu([worker(extra)], state).hosts[0].job
  const h = worker()
  const menu = statusMenu([h], { ...state, lang: 'zh' })
  assert.equal(menu.hosts[0].job, 'GPT · 第 42 步 · Loss 0.0142')
  assert.doesNotMatch(JSON.stringify(menu), /private|uuid|GPU-|pid|command|runId|remoteTs/)
  assert.equal(read({ step: 0, loss: 0 }), 'GPT · Step 0 · Loss 0')
  assert.equal(read({ world: 2, rank: 0, stepScope: 'matched' }), 'GPT · Step 42 · Loss 0.0142')
  for (const extra of [
    { world: 2, rank: 0 },
    { world: 2, rank: 0, stepScope: 'mismatch' },
    { output: 'tty' },
    { logAt: undefined },
    { logAt: 2100 },
  ] as Partial<Observation>[])
    assert.equal(read(extra), 'GPT')
  assert.equal(read({ scope: 'other' }), 'PyTorch')
  assert.equal(read({ step: undefined, layers: 8 }), 'GPT · 8 layers')
  assert.equal(read({ loss: Infinity }), 'GPT · Step 42')
  h.sample.processes!.push({ ...h.sample.processes![0] })
  assert.equal(statusMenu([h], state).hosts[0].job, undefined)
})

test('DEMO omits alerts and private job data, large fleets retain the selected host and accurate totals', () => {
  const demo = statusMenu([worker()], { ...state, demo: true })
  assert.equal(demo.alerts, 0)
  assert.equal(demo.hosts[0].job, undefined)
  const list = Array.from({ length: 65 }, (_, i) => host('machine-' + i, [0]))
  const result = statusMenu(list, { ...state, selected: 'machine-64' })
  assert.equal(result.online, 65)
  assert.equal(result.idle, 65)
  assert.equal(result.hosts.length, 64)
  assert.equal(result.hosts[0].name, 'machine-64')
  assert.equal(new Set(result.hosts.map((h) => h.name)).size, 64)
})
