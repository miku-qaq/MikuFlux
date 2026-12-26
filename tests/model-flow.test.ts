import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTrace } from '../src/views/traceParser.ts'
import {
  analyzeFlow,
  dispatchTokens,
  indexFlow,
  modelScopes,
  nextAnnotation,
} from '../src/views/flowAnalysis.ts'

const event = (name: string, ts: number, dur: number, args: Record<string, unknown> = {}, pid = 7) => ({
  ph: 'X',
  name,
  ts,
  dur,
  args,
  cat: 'kernel',
  pid,
  tid: 3,
})
const at = (ts: number, args: Record<string, unknown>, name = 'MoE Dispatch') =>
  event(name, ts, 1, { rank: 0, peer: 1, expert: 0, tokens: 4, ...args })
const scopes = (rows: ReturnType<typeof event>[]) => modelScopes(parseTrace(rows).events)

test('Only explicit model annotations populate modules and selectors', () => {
  assert.deepEqual(scopes([event('Layer 7 Attention TP EP', 0, 2, { step: 5, rank: 1, device: 2 })]), [])
  const [scope] = scopes([
    event('Embedding', 0, 2, { module: 'Embedding', step: 0 }),
    event('head tensor', 2, 1, { module: 'Attention', layer: 0, step: 0, microbatch: 0 }),
    event('AllReduce', 3, 1, { group: 'a', layer: 0 }),
    event('projection', 5, 4, { module: 'Attention', layer: 0, step: 0, microbatch: 1 }),
    event('GEMM', 20, 3, { module: 'Attention', layer: 1, step: 1 }),
    event('GEMM', 23, 1, { layer: 2 }),
  ])
  const all = analyzeFlow(scope)
  assert.deepEqual(scope.layers, ['0', '1', '2'])
  assert.deepEqual(scope.steps, ['0', '1'])
  assert.deepEqual(scope.batches, ['0', '1'])
  assert.deepEqual(
    all.modules.map((m) => m.events.length),
    [1, 2, 1, 1],
  )
  assert.deepEqual(analyzeFlow(scope, { step: '0', layer: '0', microbatch: '1' }).events, [scope.events[3]])
  assert.equal(analyzeFlow(scope, { microbatch: '2' }).events.length, 0)
})

test('Communication intervals union only within one run, rank, process, device and labeled group', () => {
  const group = { run: 'r', rank: 0, device: 0, parallel: 'TP', group: 'g' }
  const result = scopes([
    event('AllGather', 0, 12, group),
    event('AllReduce', 7, 10, group),
    event('AllReduce', 20, 4, group),
    event('GEMM', 8, 64, group),
    event('AllGather', 11, 5, { ...group, parallel: 'EP' }),
    event('AllGather', 11, 5, { ...group, device: 1 }),
    event('AllGather', 11, 5, { ...group, group: 'g2' }),
    event('AllGather', 11, 5, { ...group, group: undefined }),
    event('AllGather', 4, 101, { ...group, run: 'second' }),
    event('AllGather', 7, 125, { ...group, rank: 1 }),
    event('AllReduce', 7, 125, group, 8),
  ])
  assert.equal(result.length, 4)
  const first = analyzeFlow(result[0])
  assert.deepEqual(first.parallel, ['TP', 'EP'])
  assert.equal(first.groups.length, 4)
  assert.deepEqual(first.groups[0].intervals, [
    [0, 17],
    [20, 24],
  ])
  assert.equal(first.groups[0].duration, 21)
  assert.equal(first.routes.length, 0)
})

test('Token counts use directed dispatch records only, preserving explicit zeros and global expert IDs', () => {
  const [scope, unknown] = scopes([
    at(0, { tokens: 36 }),
    at(1, { tokens: 8 }),
    at(2, { expert: 'expert-8', tokens: 0, peer: 0 }),
    at(3, { expert: 5, tokens: 16 }),
    at(4, { expert: 6, tokens: -1 }),
    at(5, { expert: 9, tokens: 4.7 }),
    at(6, { peer: undefined }),
    at(7, { expert: undefined }),
    at(8, { tokens: 400 }, 'MoE Combine'),
    at(9, { tokens: 700 }, 'NCCL AllToAll'),
    at(10, { tokens: 100 }, 'GEMM'),
    at(11, { rank: undefined }),
  ])
  const flow = analyzeFlow(scope)
  assert.equal(flow.counted, 4)
  assert.equal(flow.total, 60)
  assert.equal(flow.peakRatio, 2.2)
  assert.deepEqual(
    flow.experts.map((e) => [e.id, e.tokens]),
    [
      ['0', 44],
      ['5', 16],
      ['expert-8', 0],
    ],
  )
  assert.equal(flow.routes.length, 7)
  assert.ok(flow.routes.every((e) => e.op === 'MoE Dispatch'))
  assert.equal(unknown.events[0].rank, '')
  assert.equal(dispatchTokens(unknown.events[0]), null)
  assert.equal(analyzeFlow(unknown).routes.length, 0)
  const repeated = [scope.events[0], scope.events[0]]
  assert.equal(analyzeFlow({ ...scope, events: repeated }).total, 36)
  const [zero] = scopes([at(0, { tokens: 0 }), at(1, { tokens: 0, expert: 1 })])
  assert.equal(analyzeFlow(zero).peakRatio, null)
})

test('Nested operator lookup is half-open and can seek backwards through gaps and repeated layers', () => {
  const [scope] = scopes([
    event('Envelope', 0, 272, { module: 'Attention' }),
    ...Array.from({ length: 270 }, (_, i) => event('gemm', i + 1, 0.5, { module: 'Attention' })),
    event('Head', 290, 10, { module: 'Head' }),
  ])
  const query = indexFlow(scope.events)
  assert.deepEqual(
    query(210).map((e) => e.name),
    ['Envelope', 'gemm'],
  )
  assert.deepEqual(
    query(210.5).map((e) => e.name),
    ['Envelope'],
  )
  assert.deepEqual(query(274), [])
  assert.deepEqual(
    query(4).map((e) => e.start),
    [0, 4],
  )
  assert.equal(nextAnnotation(scope.events, 269).start, 270)
  assert.equal(nextAnnotation(scope.events, 290).start, 0)
})
