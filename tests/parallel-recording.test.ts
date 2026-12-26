import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseTrace, overlap, type Span } from '../src/views/traceParser.ts'
import { trainingSteps } from '../src/views/traceSteps.ts'

type Kind = 'pp' | 'tp'
const ranks = ['0', '1']
const steps = ['1', '2', '3']
const batches = ['0', '1', '2', '3']
const read = (kind: Kind) =>
  JSON.parse(readFileSync(new URL('../src/recordings/gloo-' + kind + '.json', import.meta.url), 'utf8'))
const pp = parseTrace(read('pp')).events
const tp = parseTrace(read('tp')).events

function only(events: Span[], name: string) {
  const found = events.filter((e) => e.name === name)
  assert.equal(found.length, 1, name)
  return found[0]
}

for (const kind of ['pp', 'tp'] as const) {
  test(kind + ' recording uses relative microseconds, logical lanes and explicit CPU steps', () => {
    const raw = read(kind)
    assert.deepEqual(Object.keys(raw), ['traceEvents'])
    const allowed = new Set(
      'rank run device step parallel group loss layer module microbatch peer tokens'.split(' '),
    )
    for (const row of raw.traceEvents) {
      assert.deepEqual(Object.keys(row).sort(), ['args', 'cat', 'dur', 'name', 'ph', 'pid', 'tid', 'ts'])
      assert.ok(Object.keys(row.args).every((key) => allowed.has(key)))
      assert.equal(row.ph, 'X')
      assert.equal(row.cat, 'user_annotation')
      assert.ok(Number.isSafeInteger(row.ts) && row.ts >= 0 && row.ts < 60_000_000)
      assert.ok(Number.isSafeInteger(row.dur) && row.dur > 0 && row.dur < 60_000_000)
      assert.ok(ranks.includes(row.args.rank))
      assert.equal(row.pid, Number(row.args.rank) + 1)
      assert.equal(row.tid, 1)
      assert.equal(row.args.device, 'cpu')
      assert.equal(row.args.run, kind + '-cpu')
      assert.equal(row.args.parallel, kind.toUpperCase())
      assert.equal(row.args.group, kind === 'pp' ? 'pipeline' : 'tensor')
    }
    const { events, skipped, origin } = parseTrace(raw)
    assert.equal(skipped, 0)
    assert.equal(origin, 0)
    assert.equal(events.length, kind === 'pp' ? 132 : 60)
    assert.ok(events.every((e) => !e.kernel && e.op !== 'Pipeline Bubble' && !e.expert))
    assert.equal(overlap(events).ratio, null)
    for (const rank of ranks) {
      const lane = events.filter((e) => e.rank === rank)
      const markers = trainingSteps(lane)
      assert.deepEqual(
        markers.map((s) => s.number),
        steps,
      )
      for (const { marker, number, phases } of markers) {
        assert.equal(marker.step, number)
        const rows = lane.filter((e) => e.step === number)
        assert.ok(rows.every((e) => e.start >= marker.start && e.end <= marker.end))
        assert.equal(phases.at(-1)?.name, 'Optimizer Step')
        assert.equal(phases.length, kind === 'pp' ? 9 : 3)
      }
    }
  })
}

test('PP uses four microbatches and paired activation sends and gradient returns', () => {
  for (const step of steps) {
    for (const rank of ranks) {
      const rows = pp.filter((e) => e.step === step && e.rank === rank)
      const forward = rows.filter((e) => e.name === 'Forward')
      const backward = rows.filter((e) => e.name === 'Backward')
      assert.deepEqual(
        forward.map((e) => e.microbatch),
        batches,
      )
      assert.deepEqual(
        backward.map((e) => e.microbatch),
        [...batches].reverse(),
      )
      assert.ok(forward.at(-1)!.end <= backward[0].start)
      for (const phase of [...forward, ...backward]) {
        const isForward = phase.name === 'Forward'
        const action = isForward === (rank === '0') ? 'send' : 'receive'
        const bundle = rows.filter((e) => e.microbatch === phase.microbatch)
        const transfer = only(bundle, 'Send/Receive · ' + action + (isForward ? ' activation' : ' gradient'))
        assert.equal(transfer.op, 'Send/Receive')
        assert.equal(transfer.kind, 'communication')
        assert.equal(transfer.peer, rank === '0' ? '1' : '0')
        assert.equal(transfer.layer, rank)
        assert.equal(transfer.module, 'Boundary')
        assert.equal(transfer.tokens, 32)
        assert.ok(transfer.start >= phase.start && transfer.end <= phase.end)
        if (isForward) {
          const compute = only(bundle, rank === '0' ? 'Causal Attention' : 'GEMM · MLP and output head')
          assert.equal(compute.kind, 'compute')
          assert.ok(rank === '0' ? compute.end <= transfer.start : transfer.end <= compute.start)
        }
      }
    }
  }
})

test('TP reduces row-shard outputs during forward and column-shard input gradients during backward', () => {
  for (const step of steps) {
    for (const rank of ranks) {
      const rows = tp.filter((e) => e.step === step && e.rank === rank)
      const forward = only(rows, 'Forward')
      const backward = only(rows, 'Backward')
      const up = only(rows, 'GEMM · column-parallel up')
      const down = only(rows, 'GEMM · row-parallel down')
      const output = only(rows, 'All-Reduce · partial outputs')
      const gradient = only(rows, 'All-Reduce · input gradient')
      assert.ok(forward.start <= up.start && up.end <= down.start && down.end <= output.start)
      assert.ok(output.end <= only(rows, 'GEMM · output head').start && output.end <= forward.end)
      assert.ok(gradient.start >= backward.start && gradient.end <= backward.end)
      for (const operation of [output, gradient]) {
        assert.equal(operation.op, 'All-Reduce')
        assert.equal(operation.kind, 'communication')
        assert.equal(operation.module, 'MLP')
        assert.equal(operation.layer, '1')
        assert.equal(operation.peer, rank === '0' ? '1' : '0')
      }
    }
  }
})

test('same dense task gives matching PP output-stage and TP replica losses', () => {
  for (const step of steps) {
    const marker = 'Training Step ' + step
    const expected = only(
      pp.filter((e) => e.rank === '1'),
      marker,
    ).loss
    assert.ok(typeof expected === 'number' && Number.isFinite(expected))
    assert.equal(
      only(
        pp.filter((e) => e.rank === '0'),
        marker,
      ).loss,
      undefined,
    )
    for (const rank of ranks) {
      const loss = only(
        tp.filter((e) => e.rank === rank),
        marker,
      ).loss
      assert.ok(typeof loss === 'number' && Math.abs(loss - expected) < 1e-10)
    }
  }
})
