import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { GPU, Sample } from '../src/types'
import { exportHardware, readHardware } from '../src/views/traceHardware.ts'
import { deviceAtSample, sameHostSampleIndex } from '../src/views/liveTrace.ts'
import { parseTrace } from '../src/views/traceParser.ts'

const ms = 1_750_000_000_000
const us = ms * 1000
const host = 'private-alias'
const uuid = 'GPU-01234567-89ab-cdef-0123-456789abcdef'

function card(index = 0): GPU {
  return {
    index,
    vendor: 'NVIDIA',
    name: 'RTX A6000',
    uuid: index ? null : uuid,
    util: 0,
    memUtil: 100,
    memUsed: 12.5,
    memTotal: 49140,
    temp: 50,
    ecc: 0,
    power: 170.2,
    powerLimit: 300,
    clock: 1560,
    memClock: 8700,
    rx: null,
    tx: 200.5,
    nvRx: 1.25,
    nvTx: 0,
    bus: index ? null : '00000000:0a:00.0',
    pcie: 'Gen 4 ×16',
    mig: 'Disabled',
  }
}
function sample(offset = 0, extra: Partial<Sample> = {}): Sample {
  return {
    ts: ms + offset + 5000,
    remoteTs: ms + offset,
    host,
    interval: 1,
    user: 'private-user',
    source: 'private-source',
    note: 'private-note',
    phase: 'private-phase',
    system: {
      cpu: 70,
      cores: 9,
      memUsed: 4000,
      memTotal: 8000,
      swapUsed: 0,
      swapTotal: 0,
      diskUsed: 3,
      diskTotal: 4,
      read: 1,
      write: 5,
      netRx: 15,
      netTx: null,
      load: 1,
      uptime: 500,
    },
    processes: [
      {
        name: 'private-process',
        command: 'private-command',
        user: null,
        memory: 128,
        gpu: 0,
        pid: 1,
        elapsed: 2,
      },
    ],
    gpus: [card(), card(2)],
    links: [{ from: 0, to: 2, kind: 'NV2', forward: 0, reverse: 1.25 }],
    ...extra,
  }
}

const capture = () => exportHardware([sample()], host, us, us + 2000)!
function invalid(value: unknown) {
  assert.throws(() => readHardware(value), { message: 'hardware' })
}

test('combined recording strips identifying metadata and remote extras without mutating input', () => {
  const row = sample()
  Object.assign(row.gpus[0], { serial: 'private-serial', user: 'private-owner' })
  Object.assign(row.links[0], { label: 'private-label' })
  const original = structuredClone(row)
  const block = exportHardware([row], host, us, us + 1)!
  assert.deepEqual(row, original)
  assert.deepEqual(Object.keys(block).sort(), ['samples', 'version'])
  assert.deepEqual(Object.keys(block.samples[0]).sort(), ['gpus', 'interval', 'links', 'remoteTs'])
  const json = JSON.stringify(block)
  assert.ok(!json.includes('private-'))
  assert.ok(json.includes(uuid))
  const [opened] = readHardware(JSON.parse(json))!
  assert.deepEqual(
    opened,
    {
      host: 'recording',
      user: null,
      source: 'MikuFlux',
      ts: ms,
      remoteTs: ms,
      interval: 1,
      gpus: [card(), card(2)],
      links: sample().links,
      processes: null,
      system: null,
    } satisfies Sample,
    'check all fields, including null versus zero',
  )
  assert.equal(deviceAtSample(opened, [uuid]), 0)
  opened.gpus[0].util = 71
  assert.equal(row.gpus[0].util, 0)
  assert.equal(block.samples[0].gpus[0].util, 0)
})

test('recorded PCI paths and NUMA provenance survive JSON without changing older samples', () => {
  const row = sample()
  const chain = ['0000:00:1b.0', '0000:02:00.0']
  Object.assign(row.gpus[0], { numa: 0, numaSource: 'sysfs', pciPath: chain, sysfs: 'private-path' })
  Object.assign(row.gpus[1], { bus: '0000:00:10.0', numa: 1, numaSource: 'topo', pciPath: [] })
  const block = exportHardware([row, sample(1000)], host, us, us + 1000000)!
  const text = JSON.stringify(block)
  assert.ok(!text.includes('private-'))
  const [first, next] = readHardware(JSON.parse(text))!
  assert.deepEqual(first.gpus[0].pciPath, chain)
  assert.equal(first.gpus[0].numa, 0)
  assert.equal(first.gpus[0].numaSource, 'sysfs')
  assert.deepEqual(first.gpus[1].pciPath, [])
  assert.equal(first.gpus[1].numa, 1)
  assert.equal(first.gpus[1].numaSource, 'topo')
  assert.deepEqual(next.gpus, sample().gpus)
  const reopened = readHardware(block)!
  reopened[0].gpus[0].pciPath!.pop()
  assert.deepEqual(block.samples[0].gpus[0].pciPath, chain)
  chain.length = 0
  assert.equal(block.samples[0].gpus[0].pciPath!.length, 2)
})

test('combined hardware rejects malformed NUMA sources, duplicate endpoints and conflicting PCI paths', () => {
  const frame = capture().samples[0]
  const first = frame.gpus[0]
  const other = { ...frame.gpus[1], bus: '0000:00:07.0' }
  const path = ['0000:00:1b.0', '0000:02:00.0']
  const withCards = (a: object, b: object = other) => ({
    version: 1,
    samples: [{ ...frame, gpus: [{ ...first, ...a }, b] }],
  })
  for (const patch of [
    { numa: 0 },
    { numaSource: 'sysfs' },
    { numa: 1, numaSource: 'other' },
    { bus: null, numa: 1, numaSource: 'topo' },
    { bus: null, pciPath: [] },
    { bus: '00000000:00:07.0', pciPath: [] },
    { bus: '00000000:00:07.0' },
    { pciPath: null },
    { pciPath: '0000:00:1b.0' },
    { pciPath: ['/private/devices'] },
    { pciPath: [null] },
    { pciPath: ['0000:00:07.0'] },
    { pciPath: ['0001:00:07.0'] },
    { pciPath: ['0000:0a:00.0'] },
    { pciPath: ['0000:00:0A.0'] },
    { pciPath: ['0000:00:01.0', '0000:00:02.0'] },
    { pciPath: Array.from({ length: 17 }, (_, i) => '0000:' + (i + 30) + ':01.0') },
  ])
    invalid(withCards(patch))
  for (const numa of [null, -1, '0', true, 1.5, 65536]) invalid(withCards({ numa, numaSource: 'sysfs' }))
  invalid(withCards({ pciPath: path }, { ...other, bus: '0000:0b:00.0', pciPath: ['0000:00:1a.0', path[1]] }))
  const row = sample()
  Object.assign(row.gpus[0], { pciPath: ['private-data'], numa: 3, numaSource: 'private-source' })
  const block = exportHardware([row], host, us, us)!
  assert.deepEqual(readHardware(block)![0].gpus, sample().gpus)
})

test('select the requested host by remote milliseconds with one immediately preceding, unexpired frame', () => {
  const rows = [
    sample(-1500, { interval: 2 }),
    sample(-1000),
    sample(-500, { host: 'other' }),
    sample(-100, { demo: true }),
    sample(0),
    sample(10, { remoteTs: undefined }),
    sample(20, { source: 'MockProvider' }),
    sample(40),
    sample(41),
  ]
  const capture = exportHardware(rows, host, us, us + 40000)!
  assert.deepEqual(
    capture.samples.map((r) => r.remoteTs),
    [ms - 1000, ms, ms + 40],
  )
  assert.equal(exportHardware([sample(-1000)], host, us + 0.25, us + 30), undefined)
  assert.equal(exportHardware([sample(0)], host, us - 100, us - 0.25), undefined)
  assert.equal(exportHardware([sample(-5000, { interval: 5 })], host, us, us)?.samples.length, 1)
  assert.equal(exportHardware([sample(-3000, { interval: 10 }), sample(-2000)], host, us, us), undefined)
  for (const row of [
    sample(0, { host: 'other' }),
    sample(0, { demo: true }),
    sample(0, { remoteTs: undefined }),
    sample(0, { interval: 0 }),
    sample(0, { interval: 3 }),
    sample(0, { remoteTs: NaN }),
  ])
    assert.equal(exportHardware([row], host, us, us), undefined)
})

test('reject ambiguous clocks including regressions outside the chosen interval', () => {
  for (const rows of [
    [sample(), sample()],
    [sample(100), sample()],
    [sample(), sample(10000), sample(5000)],
  ])
    assert.equal(exportHardware(rows, host, us, us + 1), undefined)
  for (const [start, end] of [
    [0, 100],
    [ms, ms + 10],
    [us + 1, us],
    [NaN, us],
    [us, Infinity],
    [us, us * 1000],
  ])
    assert.equal(exportHardware([sample()], host, start, end), undefined)
  const row = capture().samples[0]
  for (const remoteTs of [ms, ms - 100]) invalid({ version: 1, samples: [row, { ...row, remoteTs }] })
})

test('trace parser restores the original clock and retains explicit telemetry gaps', () => {
  const missing = sample(1000, { gpus: [], links: [] })
  const hardware = exportHardware([sample(), missing, sample(2000)], host, us + 250000, us + 2100000)
  const traceEvents = [{ ph: 'X', ts: us + 250000, dur: 1850000, name: 'Forward', args: { device: uuid } }]
  const data = parseTrace({ traceEvents, mikufluxHardware: hardware })
  const locate = sameHostSampleIndex(data.samples!, 'recording')
  assert.equal(locate(data.origin)?.ts, ms)
  assert.equal(locate(us + 1000000)?.gpus.length, 0)
  assert.equal(locate(us + 2000000)?.remoteTs, ms + 2000)
  assert.equal(locate(us + 3000001), undefined)
  assert.equal(parseTrace({ traceEvents }).samples, undefined)
  assert.throws(() => parseTrace({ traceEvents, mikufluxHardware: null }), { message: 'hardware' })
  assert.equal(exportHardware([missing], host, us, us + 2000000), undefined)
})

test('keep explicit NVLink rates, never infer peers from PCI traffic or ambiguous identities', () => {
  const row = sample()
  Object.assign(row.gpus[0], {
    uuid: 'GPU-short',
    bus: '/private/path',
    pcie: 'private-text',
    mig: 'unknown',
  })
  row.links[0].kind = 'PHB'
  const block = exportHardware([row], host, us, us + 1)!
  const [decoded] = readHardware(block)!
  for (const key of ['uuid', 'bus', 'pcie', 'mig'] as const) assert.equal(decoded.gpus[0][key], null)
  assert.deepEqual(decoded.links, [{ from: 0, to: 2, kind: 'PHB', forward: null, reverse: null }])
  const original = capture().samples[0]
  for (const invalidLink of [
    { from: 1 },
    { from: 2 },
    { to: 90 },
    { to: 2.5 },
    { kind: 'CUSTOM' },
    { kind: 'NV0' },
    { kind: 'PIX' },
    { kind: 'PHB' },
    { forward: -1 },
    { reverse: Infinity },
    { reverse: '50' },
    { user: 'private' },
  ])
    invalid({ version: 1, samples: [{ ...original, links: [{ ...original.links[0], ...invalidLink }] }] })
  for (const pair of [
    [0, 2],
    [2, 0],
  ]) {
    const [from, to] = pair
    invalid({ version: 1, samples: [{ ...original, links: [...original.links, { from, to, kind: 'SYS' }] }] })
  }
  const ascend = { ...card(2), vendor: 'Ascend' as const, name: 'Ascend 910B' }
  invalid({ version: 1, samples: [{ ...original, gpus: [card(), ascend] }] })
  const npu = exportHardware([sample(0, { gpus: [ascend], links: [] })], host, us, us)!
  assert.equal(readHardware(npu)?.[0].gpus[0].vendor, 'Ascend')
})

test('reject unknown fields, mismatched types, invalid telemetry and identifier collisions', () => {
  assert.equal(readHardware(undefined), undefined)
  const block = capture()
  const row = block.samples[0]
  for (const value of [
    null,
    false,
    [],
    {},
    1,
    '1',
    { version: '1', samples: [row] },
    { version: 1, samples: [] },
    { ...block, version: 2 },
    { ...block, host },
    { ...block, samples: [null] },
  ])
    invalid(value)
  for (const patch of [
    { remoteTs: ms * 1000 },
    { remoteTs: ms / 1000 },
    { remoteTs: ms + 0.1 },
    { interval: -1 },
    { interval: 1.5 },
    { interval: '1' },
    { links: null },
    { gpus: {} },
    { demo: false },
    { processes: null },
    { host },
    { ts: ms },
  ])
    invalid({ version: 1, samples: [{ ...row, ...patch }] })
  for (const patch of [
    { index: -1 },
    { index: 2 },
    { index: 1024 },
    { vendor: 'Other' },
    { name: '' },
    { name: '<svg>' },
    { name: 'x'.repeat(97) },
    { name: 'bad\nname' },
    { uuid: 'GPU-truncated' },
    { uuid: 'MIG-' + uuid },
    { bus: '0000:ff:ff.0' },
    { pcie: 'Gen 0 ×8' },
    { mig: 'N/A' },
    { util: 100.1 },
    { util: true },
    { memUtil: -1 },
    { memTotal: 0 },
    { memUsed: 50000 },
    { temp: NaN },
    { rx: Infinity },
    { tx: '20' },
    { nvTx: -1 },
    { powerLimit: 0 },
    { clock: 1e20 },
    { ecc: 1.5 },
    { ecc: 2 ** 53 },
    { hostname: 'private' },
  ])
    invalid({ version: 1, samples: [{ ...row, gpus: [{ ...row.gpus[0], ...patch }, row.gpus[1]] }] })
  invalid({ version: 1, samples: [{ ...row, gpus: [card(), { ...card(2), uuid: uuid.toUpperCase() }] }] })
  invalid(JSON.parse(JSON.stringify(block).replace('"version":1', '"version":1,"__proto__":{}')))
})

test('reject oversized recordings, inventories and excessive aggregate work without silent truncation', () => {
  const row = capture().samples[0]
  invalid({ version: 1, samples: Array(4097).fill(row) })
  invalid({ version: 1, samples: [{ ...row, gpus: Array(65).fill(card()) }] })
  invalid({ version: 1, samples: [{ ...row, links: Array(2017).fill(row.links[0]) }] })
  const gpus = Array.from({ length: 64 }, (_, i) => card(i))
  const links = gpus.flatMap((a, i) =>
    gpus.slice(i + 1).map((b) => ({ from: a.index, to: b.index, kind: 'PHB' })),
  )
  const makeRows = (n: number, withLinks: boolean) =>
    Array.from({ length: n }, (_, i) => ({
      ...row,
      remoteTs: ms + i * 1000,
      gpus,
      links: withLinks ? links : [],
    }))
  invalid({ version: 1, samples: makeRows(513, false) })
  invalid({ version: 1, samples: makeRows(33, true) })
  const many = Array.from({ length: 4097 }, (_, i) => sample(i * 1000))
  assert.equal(exportHardware(many, host, us, us + 5e9), undefined)
})
