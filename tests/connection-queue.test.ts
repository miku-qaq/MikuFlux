import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ConnectionQueue } from '../src/connectionQueue.ts'

test('A remembered batch excludes ongoing sessions, dropped aliases and repeated requests', () => {
  const q = new ConnectionQueue()
  q.configure(['a', 'b', 'c', 'd', 'a'], ['a', 'c', 'd', 'gone', 'a'], true)
  assert.equal(q.manual('gone'), false)
  assert.equal(q.manual('c'), true)
  assert.deepEqual(q.begin('restore'), ['a', 'd'])
  assert.deepEqual(q.begin('all'), [])
  assert.equal(q.manual('a'), false)
  assert.deepEqual(q.take(), ['a', 'd'])
  q.sample('a')
  q.failed('d', false)
  q.stop('a')
  q.configure(['a', 'b', 'd'], ['a', 'b', 'd'], false)
  assert.equal(q.autoReconnect, true)
  assert.deepEqual(q.state().remembered, ['d'])
  assert.deepEqual(q.begin('restore'), ['d'])
})

test('Retries release first-attempt slots and stay cancellable without losing previous successes', () => {
  const q = new ConnectionQueue()
  q.configure(['a', 'b', 'c', 'd', 'e', 'f', 'manual'], ['a', 'e'])
  q.manual('manual')
  q.begin('all')
  assert.deepEqual(q.take(), ['a', 'b', 'c'])
  q.failed('a', true)
  assert.deepEqual(q.take(), ['d'])
  q.failed('a', true)
  assert.deepEqual(q.take(), [])
  q.sample('b')
  assert.deepEqual(q.take(), ['e'])
  q.failed('b', true)
  assert.deepEqual(q.cancel(), { started: ['a', 'c', 'd', 'e'], queued: ['f'] })
  assert.deepEqual([...q.requested], ['manual', 'b'])
  assert.deepEqual(q.state().remembered, ['a', 'e', 'b'])
  assert.equal(q.sample('f'), false)
  assert.equal(q.sample('e'), false)
  assert.equal(q.state().pending, 0)
  assert.equal(q.state().restoreCount, 2)
})

test('Forgetting a queued entry withdraws it, and live monitoring cannot undo a removal', () => {
  const q = new ConnectionQueue()
  const aliases = ['a', 'b', 'c', 'd', 'e']
  q.configure(aliases, aliases)
  q.begin('restore')
  q.take()
  assert.equal(q.forget('d'), true)
  assert.equal(q.forget('a'), false)
  q.sample('a')
  assert.deepEqual(q.take(), ['e'])
  assert.equal(q.remembers('a'), false)
  q.failed('a', true)
  q.sample('a')
  assert.equal(q.remembers('a'), false)
  q.stop('a')
  assert.equal(q.manual('a'), true)
  q.sample('a')
  assert.equal(q.remembers('a'), true)
})

test('A large explicit batch never dispatches more than three initial attempts at once', () => {
  const q = new ConnectionQueue()
  const names = Array.from({ length: 128 }, (_, i) => 'test-' + i)
  q.configure(names)
  q.begin('all')
  const busy = new Set<string>()
  const sent: string[] = []
  while (q.state().pending) {
    const next = q.take()
    for (const name of next) busy.add(name)
    sent.push(...next)
    assert.ok(busy.size > 0 && busy.size <= 3)
    const [done] = busy
    busy.delete(done)
    q.sample(done)
  }
  assert.deepEqual(sent, names)
  assert.equal(q.state().allCount, 0)
  assert.equal(q.state().remembered.length, names.length)
})
