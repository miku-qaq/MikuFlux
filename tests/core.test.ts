import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { Watcher, defaults } from '../src/alerts.ts'
import { append, lookup, merge, summary, csv, idle, avg } from '../src/model.ts'
import { scenarios, demoSample } from '../src/demo.ts'
import type { Sample } from '../src/types.ts'
const epoch = 1_700_000_000_000
const demo = (offset = 0) => demoSample('atlas-01', 4, 'moe', epoch + offset)
function fixture(offset = 0): Sample {
  const s = demo(offset)
  delete s.demo
  return s
}

test('nine scenarios are deterministic with bounded metrics and matched link endpoints', () => {
  assert.equal(Object.keys(scenarios).length, 9)
  for (const name of Object.keys(scenarios) as (keyof typeof scenarios)[]) {
    for (const count of [1, 2, 4, 8, 16]) {
      for (let i = 0; i < 24; i++) {
        const s = demoSample('atlas-01', count, name, epoch + 1000 * i)
        assert.equal(s.gpus.length, count)
        for (const g of s.gpus) {
          assert.ok(g.util! >= 0 && g.util! <= 100 && g.memUsed! <= g.memTotal!)
          assert.equal(
            g.nvRx,
            s.links.reduce(
              (n, l) => n + (l.from === g.index ? l.reverse! : l.to === g.index ? l.forward! : 0),
              0,
            ),
          )
          assert.equal(
            g.nvTx,
            s.links.reduce(
              (n, l) => n + (l.from === g.index ? l.forward! : l.to === g.index ? l.reverse! : 0),
              0,
            ),
          )
        }
        if (name === 'idle') assert.equal(summary(s).idle, count)
        if (name === 'memory') assert.ok(s.gpus.every((g) => g.memUsed! / g.memTotal! > 0.95))
        if (name === 'compute') assert.ok(s.gpus.every((g) => g.util! >= 93))
      }
    }
  }
  assert.deepEqual(demo(), demo())
})
test('cursor never borrows the future or fills a long gap', () => {
  const rows = [demo(), demo(1000), demo(5000)]
  assert.equal(lookup(rows, epoch - 1), undefined)
  assert.equal(lookup(rows, epoch + 1000), rows[1])
  assert.equal(lookup(rows, epoch + 1300), rows[1])
  assert.equal(lookup(rows, epoch + 3500), undefined)
  assert.deepEqual(
    merge(rows, [demo(1000), demo(6000)], epoch + 1).map((v) => v.ts - epoch),
    [1000, 5000, 6000],
  )
  assert.deepEqual(
    append(rows, demo(7100), 3000).map((v) => v.ts - epoch),
    [5000, 7100],
  )
})
test('unknown is never zero, idle needs complete process information', () => {
  assert.equal(avg([null, null]), null)
  assert.equal(avg([null, 50]), 50)
  const s = demoSample('atlas-01', 1, 'idle', epoch)
  assert.ok(idle(s, s.gpus[0]))
  s.processes = null
  assert.equal(summary(s).idle, null)
  assert.ok(!idle(s, s.gpus[0]))
  s.processes = []
  s.gpus[0].util = null
  assert.ok(!idle(s, s.gpus[0]))
})
test('demo, dropped SSH and missing processes cannot imply exit', () => {
  const w = new Watcher()
  const rules = { ...defaults, pid: 18103, mem: 1, hold: 0 }
  assert.deepEqual(w.sample(demo(), rules), [])
  assert.equal(w.lost('atlas-01', epoch, rules).length, 0)
  w.sample(fixture(), rules)
  assert.equal(w.lost('atlas-01', epoch + 40, rules).length, 1)
  const s = fixture(1000)
  s.processes = []
  assert.ok(!w.sample(s, rules).some((a) => a.en.includes('PID')))
  w.sample(fixture(2000), rules)
  assert.equal(w.sample({ ...s, ts: epoch + 3000, processes: null }, rules).length, 0)
  assert.equal(w.sample({ ...s, ts: epoch + 4000 }, rules).length, 0)
  w.sample(fixture(5000), rules)
  assert.equal(w.sample({ ...s, ts: epoch + 6000 }, rules).filter((a) => a.en.includes('PID')).length, 1)
})
test('thermal hold and cooldown use sample times, reset after a gap', () => {
  const w = new Watcher()
  const rules = { ...defaults, temp: 30, hold: 2, cool: 60 }
  for (const t of [0, 1000, 8000, 9000]) assert.equal(w.sample(fixture(t), rules).length, 0)
  assert.equal(w.sample(fixture(10000), rules).length, 4)
  assert.equal(w.sample(fixture(11000), rules).length, 0)
})
test('CSV escapes string cells, leaves nulls empty and excludes process commands', () => {
  const s = demo()
  s.gpus[0].name = '=1,"foo"'
  s.gpus[0].util = null
  const text = csv([s])
  assert.ok(text.includes(`"'=1,""foo"""`))
  assert.ok(!text.includes('null') && !text.includes('pretrain.py'))
})

import { waveform } from '../src/waveform.ts'
test('timeline breaks transmission paths across missing timestamps and counter changes', () => {
  const rows = [fixture(), fixture(1000), fixture(2000), fixture(5000)]
  rows[1].gpus[0].nvTx = null
  const [util, tx] = waveform(rows, 0, epoch, 5000)
  assert.equal(util.split('M').length - 1, 2)
  assert.equal(tx.split('M').length - 1, 4)
})
test('only compare continuous samples of the same devices for PID and memory changes', () => {
  for (const change of ['replacement', 'missing', 'late', 'reordered']) {
    const w = new Watcher()
    const rules = { ...defaults, pid: 18103 }
    w.sample(fixture(), rules)
    const s = fixture(change === 'late' ? 2000 : change === 'reordered' ? -500 : 1000)
    s.processes = []
    s.gpus[0].memUsed = 0
    if (change === 'replacement') s.gpus[0].uuid = 'replacement'
    if (change === 'missing') s.gpus.shift()
    const alarms = w.sample(s, rules)
    assert.ok(!alarms.some((a) => a.en.includes('PID') || a.en === 'Memory released'), change)
  }
})
test('losing one card retains thermal timers for the other three, missing fleet alerts use hold time', () => {
  const w = new Watcher()
  const rules = { ...defaults, temp: 30, hold: 2 }
  w.sample(fixture(), rules)
  const fewer = fixture(1000)
  fewer.gpus.pop()
  w.sample(fewer, rules)
  const high = w.sample({ ...fewer, ts: epoch + 2000 }, rules)
  assert.deepEqual(
    high.map((a) => a.gpu),
    [0, 1, 2],
  )
  for (const offset of [3000, 4000, 5000, 6000]) {
    const alarms = w.sample({ ...fixture(offset), gpus: [], processes: null }, rules)
    assert.equal(alarms.filter((a) => a.en === 'No devices reported').length, offset === 5000 ? 1 : 0)
  }
})
