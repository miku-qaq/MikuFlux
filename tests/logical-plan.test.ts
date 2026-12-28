import assert from 'node:assert/strict'
import { test } from 'node:test'
import { demoSample, servers } from '../src/demo.ts'
import { logicalPlan, peerEdges } from '../src/twin/logicalPlan.ts'
import type { Link, Proc, Sample } from '../src/types.ts'

function fixture(links: Link[] = []): Sample {
  const s = demoSample(servers[1], 4, 'idle', 1712345025000)
  return {
    ...s,
    demo: false,
    links,
    gpus: [
      { ...s.gpus[0], index: 9, bus: '0000:80:05.0', pciPath: [], numa: 1, numaSource: 'topo' },
      {
        ...s.gpus[1],
        index: 5,
        bus: '0000:05:00.0',
        pciPath: ['0000:00:01.0', '0000:02:02.0'],
        numa: 0,
        numaSource: 'sysfs',
      },
      { ...s.gpus[2], index: 3, bus: '0000:81:00.0' },
      {
        ...s.gpus[3],
        index: 0,
        bus: '0000:04:00.0',
        pciPath: ['0000:00:01.0', '0000:02:01.0'],
        numa: 0,
        numaSource: 'sysfs',
      },
    ],
  }
}
function worker(gpu: number, pid: number, started?: number): Proc {
  return {
    gpu,
    pid,
    name: 'python',
    memory: 1024,
    elapsed: 44,
    command: null,
    user: null,
    observation: started == null ? undefined : { scope: 'owner', started },
  }
}

test('Logical tree shares upstream paths and preserves original indices for direct, bridged and unknown devices', () => {
  const sample = fixture()
  const before = structuredClone(sample)
  const { nodes, edges, devices } = logicalPlan(sample)
  assert.deepEqual(
    devices.map((d) => [d.gpu.index, d.slot]),
    [
      [0, 3],
      [5, 1],
      [9, 0],
      [3, 2],
    ],
  )
  assert.deepEqual(nodes, [
    { id: '0000:00', kind: 'root', level: 0, gpus: [0, 5] },
    { id: '0000:00:01.0', kind: 'bridge', level: 1, gpus: [0, 5] },
    { id: '0000:02:01.0', kind: 'bridge', level: 2, gpus: [0] },
    { id: '0000:02:02.0', kind: 'bridge', level: 2, gpus: [5] },
    { id: '0000:80', kind: 'root', level: 0, gpus: [9] },
  ])
  assert.deepEqual(edges, [
    { from: '0000:00', to: '0000:00:01.0', gpus: [0, 5] },
    { from: '0000:00:01.0', to: '0000:02:01.0', gpus: [0] },
    { from: '0000:02:01.0', to: 'gpu:0', gpus: [0] },
    { from: '0000:00:01.0', to: '0000:02:02.0', gpus: [5] },
    { from: '0000:02:02.0', to: 'gpu:5', gpus: [5] },
    { from: '0000:80', to: 'gpu:9', gpus: [9] },
  ])
  assert.equal(devices[3].root, undefined)
  assert.equal(devices[3].path, undefined)
  assert.deepEqual(sample, before)
})

test('Process counts distinguish zero and missing while jobs require one lifetime per card and PID', () => {
  const sample = fixture()
  assert.ok(logicalPlan(sample).devices.every((d) => d.pids?.length === 0))
  assert.ok(logicalPlan({ ...sample, processes: null }).devices.every((d) => d.pids === null))
  sample.processes = [
    worker(0, 77, 10),
    worker(5, 77, 10),
    worker(0, 61),
    worker(5, 29, 20),
    worker(5, 29, 30),
    worker(5, 25, 20),
    worker(5, 25, 20),
    worker(0, 0, 3),
    worker(17, 91, 40),
  ]
  const plan = logicalPlan(sample)
  assert.deepEqual(
    plan.devices.map((d) => d.pids),
    [[61, 77], [25, 29, 77], [], []],
  )
  assert.deepEqual(
    plan.devices.flatMap((d) => d.jobs.map((j) => [j.gpu.index, j.process.pid])),
    [
      [0, 77],
      [5, 77],
    ],
  )
  const { devices, edges } = logicalPlan({ ...sample, demo: true })
  assert.equal(edges.length, 0)
  assert.ok(devices.every((d) => !d.jobs.length))
})

test('Only physical NVIDIA devices have PCI and peer paths, mixed vendor samples retain explicit processes', () => {
  const sample = fixture([
    { from: 0, to: 5, kind: 'NV4' },
    { from: 9, to: 0, kind: 'PHB' },
    { from: 3, to: 0, kind: 'NV2' },
  ])
  sample.gpus[3].mig = 'Enabled'
  sample.gpus[0].vendor = 'Ascend'
  sample.gpus[2].uuid = 'MIG-instance'
  sample.gpus[2].pciPath = []
  sample.processes = [worker(9, 42, 121), worker(3, 99, 88)]
  const plan = logicalPlan(sample)
  assert.deepEqual(
    plan.edges.filter((e) => e.to.startsWith('gpu:')).map((e) => e.to),
    ['gpu:0', 'gpu:5'],
  )
  assert.deepEqual(plan.devices.find((d) => d.gpu.index === 9)?.pids, [42])
  assert.equal(plan.devices.find((d) => d.gpu.index === 3)?.pids, null)
  assert.deepEqual(peerEdges(sample, 0), [sample.links[0]])
  const duplicate = { ...sample, gpus: [...sample.gpus, sample.gpus[3]] }
  assert.deepEqual(peerEdges(duplicate, 0), [])
  assert.ok(logicalPlan(duplicate).edges.every((e) => !e.gpus.includes(0)))
})

test('Selection preserves original direction and rates, excludes contradictory pairs and never creates PCI parents', () => {
  const sample = fixture([
    { from: 5, to: 0, kind: 'PHB', forward: 92 },
    { from: 0, to: 9, kind: 'NV2', forward: 11, reverse: 0 },
    { from: 9, to: 0, kind: 'NV2', forward: 0, reverse: 11 },
    { from: 9, to: 5, kind: 'NV4' },
    { from: 5, to: 9, kind: 'PIX' },
    { from: 3, to: 0, kind: 'PIX' },
    { from: 0, to: 42, kind: 'NV4' },
    { from: 0, to: 0, kind: 'NV1' },
    { from: 3, to: 5, kind: 'NV0' },
    { from: 3, to: 9, kind: 'NV65' },
  ])
  for (const g of sample.gpus) delete g.pciPath
  const before = structuredClone(sample)
  const links = peerEdges(sample, 0)
  assert.deepEqual(
    links.map((l) => l.kind),
    ['NV2', 'PIX', 'PHB'],
  )
  assert.equal(links[2].forward, null)
  assert.equal(links[0], sample.links[1])
  assert.deepEqual(peerEdges(sample, 9), [sample.links[1]])
  assert.deepEqual(peerEdges(sample, null), [sample.links[1]])
  assert.deepEqual(peerEdges(sample, 99), [])
  assert.deepEqual(logicalPlan(sample).nodes, [])
  assert.deepEqual(sample, before)
})

test('Dense NVLink overview is bounded and independent of link order, selection exposes all peers', () => {
  const sample = demoSample(servers[0], 40, 'tp', 1712345025000)
  assert.ok(peerEdges(sample, null).length)
  sample.demo = false
  sample.links = sample.gpus.flatMap(({ index: from }) =>
    sample.gpus.slice(from + 1).map(({ index: to }) => ({ from, to, kind: 'NV4' })),
  )
  const links = peerEdges(sample, null)
  assert.equal(links.length, 32)
  assert.equal(new Set(links.map((l) => l.from)).size, 32)
  sample.links.reverse()
  assert.deepEqual(peerEdges(sample, null), links)
  assert.equal(peerEdges(sample, 39).length, 39)
})
