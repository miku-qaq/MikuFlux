import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { readTrace, parseTrace } from '../src/views/traceParser.ts'

test('Streaming JSONL preserves UTF-8 across chunks, CR/LF, blank and damaged rows and a final line without a newline', async () => {
  const rows = [
    { ph: 'X', ts: 9, dur: 3, name: 'Attention 注意力 💎' },
    { ph: 'X', ts: 1, dur: 2, name: '反向' },
  ]
  const input = [JSON.stringify(rows[0]), '', '{', '{"ph":"B"}', JSON.stringify(rows[1])].join('\r\n')
  const bytes = new TextEncoder().encode(input)
  const file = new File([bytes], 'trace.jsonl')
  Object.defineProperties(file, {
    text: {
      value: () => {
        throw new Error('whole-file read')
      },
    },
    stream: {
      value: () =>
        new ReadableStream({
          start(c) {
            for (const b of bytes) c.enqueue(Uint8Array.of(b))
            c.close()
          },
        }),
    },
  })
  for (const f of [file, new File([gzipSync(input)], 'trace.jsonl.gz')]) {
    const actual = await readTrace(f, bytes.length)
    assert.deepEqual(actual, { data: { ...parseTrace(rows), skipped: 2 }, bytes: bytes.length })
    await assert.rejects(() => readTrace(f, bytes.length - 1), /large/)
  }
})
test('Streaming JSONL handles a line split across many chunks and retains only selected fields', async () => {
  const row = { ph: 'X', ts: 0, dur: 2, name: 'GEMM', args: { padding: 'z'.repeat(800000) } }
  const bytes = JSON.stringify(row)
  const { data } = await readTrace(new File([bytes], 'source.jsonl'), bytes.length)
  assert.equal(data.events.length, 1)
  assert.ok(JSON.stringify(data).length < 1024)
})
