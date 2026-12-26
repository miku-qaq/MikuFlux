import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Link } from '../src/types.ts'
import { demoSample, servers } from '../src/demo.ts'
import { groupPeers, peerRelations } from '../src/twin/peers.ts'

const fixture = (links: Link[]) => ({
  ...demoSample(servers[1], 4, 'compute', 1712345025000),
  source: 'SyntheticFixture',
  demo: false,
  links,
})

test('A6000 PHB descriptors are symmetric for selection and do not manufacture directional rates', () => {
  const ids = [0, 1, 2, 3]
  const links = ids.flatMap((from, i) => ids.slice(i + 1).map((to) => ({ from, to, kind: 'PHB' })))
  const sample = fixture(links)
  for (const id of ids) {
    const groups = groupPeers(peerRelations(sample, id))
    assert.equal(groups.length, 1)
    assert.equal(groups[0].kind, 'PHB')
    assert.deepEqual(
      groups[0].devices.map((peer) => peer.id),
      ids.filter((i) => i !== id),
    )
    for (const { link } of groups[0].devices) {
      assert.ok(links.includes(link))
      assert.equal(link.forward, undefined)
      assert.equal(link.reverse, undefined)
    }
  }
})

test('Mixed levels follow reported device indices, preserving the original link direction for inspection', () => {
  const sample = fixture([
    { from: 3, to: 8, kind: 'PXB' },
    { from: 8, to: 1, kind: 'PHB' },
    { from: 0, to: 8, kind: 'PIX' },
    { from: 0, to: 3, kind: 'NV4', forward: 20, reverse: null },
  ])
  sample.gpus[2].index = 8
  assert.deepEqual(
    groupPeers(peerRelations(sample, 8)).map(({ kind, devices }) => [kind, devices[0].id]),
    [
      ['PIX', 0],
      ['PXB', 3],
      ['PHB', 1],
    ],
  )
  assert.equal(peerRelations(sample, 3).get(0)?.link, sample.links[3])
  assert.equal(peerRelations(sample, 2).size, 0)
})

test('Only unambiguous supported peers from a matching sample can be selected', () => {
  const sample = fixture([
    { from: 0, to: 1, kind: 'NODE' },
    { from: 1, to: 0, kind: 'NODE' },
    { from: 0, to: 2, kind: 'SYS' },
    { from: 2, to: 0, kind: 'PHB' },
    { from: 0, to: 2, kind: 'SYS' },
    { from: 0, to: 3, kind: 'NV0' },
    { from: 0, to: 3, kind: 'unknown' },
    { from: 0, to: 4, kind: 'PIX' },
    { from: 0, to: 0, kind: 'PHB' },
  ])
  assert.deepEqual([...peerRelations(sample, 0).keys()], [1])
  assert.equal(peerRelations(sample, null).size, 0)
  assert.equal(peerRelations(undefined, 0).size, 0)
  assert.equal(peerRelations({ ...sample, demo: true }, 0).size, 0)
  assert.equal(peerRelations(fixture([]), 0).size, 0)
  sample.gpus[1].vendor = 'Ascend'
  assert.equal(peerRelations(sample, 0).size, 0)
})
