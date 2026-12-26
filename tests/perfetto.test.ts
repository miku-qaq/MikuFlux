import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { decodePerfetto } from '../src/views/perfetto.ts'
import { parseTrace, readTrace } from '../src/views/traceParser.ts'

// Tiny test-only protobuf writer. No application reader code is shared.
type U = number | bigint
function varint(value: U) {
  const out: number[] = []
  let n = BigInt(value)
  while (n > 127n) {
    out.push(Number(n & 127n) | 128)
    n >>= 7n
  }
  return [...out, Number(n)]
}
const uint = (id: number, n: U) => [...varint(id * 8), ...varint(n)]
const msg = (id: number, ...fields: number[][]) => {
  const body = fields.flat()
  return [...varint(id * 8 + 2), ...varint(body.length), ...body]
}
const str = (id: number, text: string) => msg(id, [...new TextEncoder().encode(text)])
const trace = (...packets: number[][]) => Uint8Array.from(packets.flat())
const pkt = (seq: number, ...fields: number[][]) => msg(1, uint(10, seq), ...fields)
const event = (kind: number, ...fields: number[][]) => msg(11, uint(9, kind), ...fields)
const begin = (ts: U, track: U, name: string, seq = 1) =>
  pkt(seq, uint(8, ts), event(1, uint(11, track), str(23, name)))
const end = (ts: U, track: U, seq = 1) => pkt(seq, uint(8, ts), event(2, uint(11, track)))
const iid = (id: number, name: string) => msg(2, uint(1, id), str(2, name))
const first = begin(1000, 7, 'GEMM'),
  last = end(3500, 7)
const valid = [first, last]

test('Offline importer routes both binary extensions and caps gzip expansion', async () => {
  const raw = trace(first, pkt(1, uint(8, 2000), event(3)), last)
  const zipped = new Uint8Array(gzipSync(raw))
  for (const name of ['steps.pftrace', 'steps.perfetto-trace.gz']) {
    const file = new File([name.endsWith('.gz') ? zipped : raw], name)
    const { data, bytes } = await readTrace(file, raw.length)
    assert.equal(bytes, raw.length)
    assert.equal(data.skipped, 1)
    assert.equal(data.duration, 2.5)
    await assert.rejects(() => readTrace(file, raw.length - 1), /^Error: large$/)
  }
})

test('Decodes a hand-encoded Trace.packet with 1000 ns begin and 3500 ns end', () => {
  const bytes = Buffer.from('0a1040e8075a0b48015807ba010447454d4d0a0940ac1b5a0448025807', 'hex')
  const decoded = decodePerfetto(bytes)
  assert.equal(decoded.skipped, 0)
  const result = parseTrace(decoded)
  assert.equal(result.origin, 1)
  assert.equal(result.duration, 2.5)
  assert.equal(result.events[0].name, 'GEMM')
  assert.equal(result.events[0].rank, '')
  assert.equal(result.events[0].device, '')
})

test('64-bit UUIDs, UTF-8, late descriptors and nested slices preserve identity', () => {
  const uuid = (1n << 63n) + 17n
  const out = decodePerfetto(
    trace(
      begin(0, uuid, '训练 Step 1'),
      pkt(1, uint(8, 1000), event(1, uint(11, uuid), str(23, 'GEMM · QKᵀ'), str(22, 'cpu_op'))),
      begin(1200, uuid + 1n, 'ncclAllReduce'),
      end(2000, uuid),
      end(3500, uuid + 1n),
      end(5000, uuid),
      pkt(1, msg(60, uint(1, uuid), str(10, 'Worker Rank 77'), msg(4, uint(1, 404), uint(2, 55)))),
      pkt(1, msg(60, uint(1, uuid + 1n), uint(5, 22), str(2, 'child'))),
      pkt(1, msg(60, uint(1, 22), msg(3, uint(1, 405)))),
    ),
  )
  assert.equal(out.skipped, 0)
  const events = parseTrace(out).events
  assert.deepEqual(
    events.map((e) => [e.name, e.start, e.end, e.pid, e.tid, e.rank]),
    [
      ['训练 Step 1', 0, 5, '404', '55', ''],
      ['GEMM · QKᵀ', 1, 2, '404', '55', ''],
      ['ncclAllReduce', 1.2, 3.5, '405', 'track:' + (uuid + 1n), ''],
    ],
  )
  assert.equal(events[1].category, 'cpu_op')
  assert.deepEqual((out.traceEvents[0] as { args: unknown }).args, {
    track_uuid: String(uuid),
    track_name: 'Worker Rank 77',
  })
})

test('Per-sequence defaults, same-packet interning, packed and unpacked categories', () => {
  const reset = (seq: number, track: number) =>
    pkt(seq, uint(13, 1), msg(59, msg(11, uint(11, track)), uint(58, 3)))
  const start = (seq: number, name: string) =>
    pkt(
      seq,
      uint(13, 2),
      uint(8, 3000),
      event(1, uint(10, 1), uint(3, 2), msg(3, varint(3))),
      msg(12, iid(1, name), msg(1, uint(1, 2), str(2, 'gpu_kernel')), msg(1, uint(1, 3), str(2, 'math'))),
    )
  const stop = (seq: number, ts: number) => pkt(seq, uint(13, 2), uint(8, ts), event(2))
  const data = decodePerfetto(
    trace(reset(1, 20), reset(2, 21), start(1, 'A'), start(2, 'B'), stop(1, 4000), stop(2, 5000)),
  )
  assert.equal(data.skipped, 0)
  assert.deepEqual(
    parseTrace(data).events.map((e) => [e.name, e.category, e.tid, e.end]),
    [
      ['B', 'gpu_kernel,math', 'track:21', 2],
      ['A', 'gpu_kernel,math', 'track:20', 1],
    ],
  )
})

test('Custom incremental clock uses explicit unit and advances even on non-slice packets', () => {
  const clock = (base?: number) =>
    pkt(
      7,
      msg(6, msg(1, uint(1, 64), uint(3, 1), uint(4, 1000), ...(base === undefined ? [] : [uint(2, base)]))),
    )
  const emit = (time: number, kind: number) =>
    pkt(7, uint(13, 2), uint(8, time), event(kind, ...(kind === 1 ? [str(23, 'Attention')] : [])))
  const data = decodePerfetto(
    trace(
      pkt(7, uint(13, 1), msg(59, uint(58, 64))),
      clock(),
      emit(1, 1),
      emit(4, 2),
      clock(100),
      emit(10, 1),
      emit(3, 3),
      pkt(7, uint(8, 5)),
      emit(2, 2),
      clock(200),
      emit(20, 1),
      emit(30, 2),
    ),
  )
  assert.equal(data.skipped, 2)
  assert.deepEqual(
    data.traceEvents.map((e) => {
      const { ts, dur } = e as { ts: number; dur: number }
      return [ts, dur]
    }),
    [
      [110, 10],
      [220, 30],
    ],
  )
})

test('Loss and unavailable incremental state cannot bridge a gap or reuse stale interned data', () => {
  const invalidStart = pkt(3, uint(8, 0), uint(13, 2), event(1, str(23, 'no state')))
  const ref = pkt(3, uint(8, 3000), uint(13, 2), event(1, uint(10, 7)))
  const out = decodePerfetto(
    trace(
      invalidStart,
      pkt(3, uint(13, 1), msg(12, iid(7, 'old'))),
      ref,
      pkt(3, uint(42, 3)),
      end(5000, 0, 3),
      pkt(3, uint(41, 1)),
      ref,
      end(5500, 0, 3),
      pkt(3, msg(12, iid(7, 'new'))),
      ref,
      end(8000, 0, 3),
    ),
  )
  assert.equal(out.skipped, 4)
  assert.equal(out.traceEvents.length, 1)
  assert.equal(parseTrace(out).events[0].name, 'new')
})

test('Invalid children consume their own ends, unmatched or non-positive ranges are omitted', () => {
  const out = decodePerfetto(
    trace(
      first,
      pkt(1, uint(8, 1100), event(1, uint(11, 7), uint(10, 9))),
      end(1200, 7),
      pkt(1, event(1, uint(11, 7), str(23, 'no timestamp'))),
      end(1300, 7),
      begin(2000, 8, 'zero'),
      end(2000, 8),
      last,
      end(4000, 7),
      begin(4100, 9, 'open'),
    ),
  )
  assert.equal(out.skipped, 5)
  assert.equal(parseTrace(out).duration, 2.5)
})

test('Refuses mixed clocks, cross-sequence pairs, unsupported time, compression and invalid input', () => {
  const pair = [
    pkt(2, uint(8, 2000), uint(58, 3), event(1, str(23, 'B'))),
    pkt(2, uint(8, 4000), uint(58, 3), event(2)),
  ]
  for (const bytes of [
    trace(...valid, ...pair),
    trace(first, end(9000, 7, 2)),
    trace(first, pkt(1, uint(8, 2000), uint(58, 3), event(2, uint(11, 7)))),
    trace(first, pkt(1, uint(8, 2000), event(2, uint(11, 7), uint(1, 50)))),
    trace(...valid, pkt(1, msg(50, [1, 2]))),
    trace(...valid, pkt(1, msg(133, [1, 2]))),
    trace(...valid, pkt(1, uint(98, 2))),
  ])
    assert.throws(() => decodePerfetto(bytes), /^Error: perfetto$/)
  for (const data of [
    trace(),
    trace([10, 14, 2]),
    trace([10, 2, 8, 128]),
    trace([10, 1, 0]),
    trace([10, ...Array(10).fill(255)]),
    trace(...valid, pkt(1, msg(11, msg(23, [255])))),
    trace(...valid, pkt(1, event(1, str(23, 'two'), uint(10, 3)))),
  ])
    assert.throws(() => decodePerfetto(data), /^Error: format$/)
  assert.throws(() => decodePerfetto(trace(begin(0, 1, 'x'.repeat(16385)))), /^Error: large$/)
  assert.throws(() => decodePerfetto(trace(...Array(1025).fill(first))), /^Error: large$/)
})
