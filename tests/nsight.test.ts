import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { gzipSync } from 'node:zlib'
import { importTrace, overlap } from '../src/views/traceParser.ts'

const names = 'Start (ns),Duration (ns),CorrId,GrdX,BlkX,Device,Ctx,Strm,Name'
const lines = [
  '5000,10000,12,32,4,GPU (0),1,3,"ncclDevKernel_AllReduce_Sum<float, int>"',
  '0,10000,11,12,128,GPU (0),1,1,"gemm<""a"", b>"',
  '4000,1000,13,,,GPU (0),2,1,[CUDA memcpy HtoD]',
]

test('Nsight GPU rows retain quoted names, units, device, stream, and unknown PID without inventing overlap', async () => {
  const input = ['\uFEFF' + names, ...lines, 'bad', '5,1,3,12,128,GPU (0),1,1,"unclosed'].join('\r\n')
  for (const file of [new File([input], 'x.csv'), new File([gzipSync(input)], 'x.CSV.GZ')]) {
    const result = await importTrace(file)
    assert.equal(result.duration, 15)
    assert.equal(result.skipped, 2)
    const [a, b, c] = result.events
    assert.equal(a.name, 'gemm<"a", b>')
    assert.equal(a.pid, '')
    assert.equal(a.stream, '1')
    assert.equal(a.kernel, true)
    assert.equal(a.op, 'GEMM')
    assert.equal(b.kernel, false)
    assert.notEqual(b.track, a.track)
    assert.equal(c.op, 'All-Reduce')
    assert.equal(c.start, 5)
    assert.equal(c.device, 'GPU (0)')
    assert.equal(overlap(result.events).ratio, null)
  }
})
test('Nsight explicit PID enables overlap and malformed or ambiguous columns fail closed', async () => {
  const input = [names + ',PID', ...lines.map((v) => v + ',42')].join('\n')
  const read = (s: string) => importTrace(new File([s], 'x.csv'))
  assert.equal(overlap((await read(input)).events).ratio, 0.5)
  for (const header of [names, names.replaceAll('(ns)', '(ms)')])
    await assert.rejects(() => read([names, lines[0], header, lines[1]].join('\n')), /nsight/)
  for (const h of ['Start (ticks)', 'Start', 'Start (us),Start (ns)', 'Name']) {
    await assert.rejects(() => read(input.replace('Start (ns)', h)), /nsight/)
  }
  await assert.rejects(() => read('Time (%),Total Time (ns),Name\n80,200,GEMM'), /nsight/)
})
