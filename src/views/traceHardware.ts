import type { GPU, Link, Sample } from '../types'
import { hardwareEndpoints, pciAddress } from '../twin/hardware.ts'

type Frame = Pick<Sample, 'interval' | 'gpus' | 'links'> & { remoteTs: number }
export type TraceHardware = { version: 1; samples: Frame[] }

const firstMs = 946684800000 // 2000-01-01 UTC
const lastMs = 4102444800000 // 2100-01-01 UTC, exclusive
const maxFrames = 4096
const maxCards = 64
const maxPairs = (maxCards * (maxCards - 1)) / 2
const intervals = new Set([1, 2, 5, 10])
const uuid = /^GPU-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const bus = /^(?:[\da-f]{4}|[\da-f]{8}):[\da-f]{2}:[01][\da-f]\.[0-7]$/i
const pcie = /^Gen [1-9] ×(?:1|2|4|8|16|32|64)$/
const mig = /^(?:Enabled|Disabled)$/
const topology = /^(?:PIX|PXB|PHB|NODE|SYS|SOC|NV(?:[1-9]|[1-5]\d|6[0-4]))$/
const model = /^[\p{L}\p{N}][\p{L}\p{N} .,_+()®™·-]{0,95}$/u
const maxRate = 1_000_000_000
const frameKeys = ['remoteTs', 'interval', 'gpus', 'links']
const gpuKeys = [
  'index',
  'vendor',
  'name',
  'uuid',
  'bus',
  'numa',
  'numaSource',
  'pciPath',
  'pcie',
  'mig',
  'util',
  'memUtil',
  'memUsed',
  'memTotal',
  'temp',
  'power',
  'powerLimit',
  'clock',
  'memClock',
  'rx',
  'tx',
  'nvRx',
  'nvTx',
  'ecc',
]
const linkKeys = ['from', 'to', 'kind', 'forward', 'reverse']

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('hardware')
}

function record(value: unknown, keys: string[], importing: boolean) {
  check(value && typeof value === 'object' && !Array.isArray(value))
  if (importing) {
    const proto = Object.getPrototypeOf(value)
    check(proto === Object.prototype || proto === null)
    check(Object.keys(value).every((key) => keys.includes(key)))
  }
  return value as Record<string, unknown>
}

function integer(n: unknown, max: number): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= max
}

function timestamp(n: unknown): n is number {
  return integer(n, lastMs - 1) && n >= firstMs
}

function metric(n: unknown, max: number, positive = false) {
  if (n === null) return null
  check(typeof n === 'number' && Number.isFinite(n) && n <= max && (positive ? n > 0 : n >= 0))
  return n
}

function optional(value: unknown, allowed: RegExp, importing: boolean) {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' && allowed.test(value)) return value
  // Don't turn abbreviated identifiers or free-form driver notes into metadata.
  check(!importing)
  return null
}

function gpu(value: unknown, importing: boolean): GPU {
  const g = record(value, gpuKeys, importing)
  const { index, name, vendor } = g
  check(integer(index, 1023) && (vendor === 'NVIDIA' || vendor === 'Ascend'))
  check(typeof name === 'string' && model.test(name))
  check(Object.hasOwn(g, 'uuid') && g.uuid !== undefined)
  const id = optional(g.uuid, uuid, importing)
  check(!id || vendor === 'NVIDIA')
  const memUsed = metric(g.memUsed, 2 ** 25)
  const memTotal = metric(g.memTotal, 2 ** 25, true)
  check(memUsed === null || memTotal === null || memUsed <= memTotal)
  check(g.ecc === null || integer(g.ecc, Number.MAX_SAFE_INTEGER))
  return {
    index,
    name,
    vendor,
    uuid: id,
    memUsed,
    memTotal,
    bus: optional(g.bus, bus, importing),
    pcie: optional(g.pcie, pcie, importing),
    mig: optional(g.mig, mig, importing),
    util: metric(g.util, 100),
    memUtil: metric(g.memUtil, 100),
    temp: metric(g.temp, 250),
    power: metric(g.power, 100_000),
    powerLimit: metric(g.powerLimit, 100_000, true),
    clock: metric(g.clock, 1_000_000),
    memClock: metric(g.memClock, 1_000_000),
    rx: metric(g.rx, maxRate),
    tx: metric(g.tx, maxRate),
    nvRx: metric(g.nvRx, maxRate),
    nvTx: metric(g.nvTx, maxRate),
    ecc: g.ecc,
  }
}

// Build new objects in both directions. Never spread a host sample or a value
// supplied by a trace file into the recording or the application state.
function frames(rows: unknown[], importing: boolean): Frame[] {
  check(rows.length > 0 && rows.length <= maxFrames)
  let previous = 0
  let cardCount = 0
  let linkCount = 0
  const result: Frame[] = []
  for (const value of rows) {
    const r = record(value, frameKeys, importing)
    const { remoteTs, interval } = r
    check(timestamp(remoteTs) && remoteTs > previous)
    check(typeof interval === 'number' && intervals.has(interval))
    previous = remoteTs
    check(Array.isArray(r.gpus) && r.gpus.length <= maxCards)
    check(Array.isArray(r.links) && r.links.length <= maxPairs)
    cardCount += r.gpus.length
    linkCount += r.links.length
    check(cardCount <= 32_768 && linkCount <= 65_536)
    const cards = new Map<number, GPU>()
    const ids = new Set<string>()
    const buses = new Set<string>()
    for (const raw of r.gpus) {
      const card = gpu(raw, importing)
      check(!cards.has(card.index))
      cards.set(card.index, card)
      const address = pciAddress(card.bus)
      if (address) {
        check(!buses.has(address))
        buses.add(address)
      }
      if (card.uuid) {
        const id = card.uuid.toLowerCase()
        check(!ids.has(id))
        ids.add(id)
      }
    }
    // Check the whole frame so no GPU can also be a bridge, and shared
    // downstream buses cannot have incompatible parents. Copy only verified
    // fields. Older files have no locality keys and remain unchanged.
    const gpus = [...cards.values()]
    for (const { gpu: raw, slot, node, path } of hardwareEndpoints(r.gpus)) {
      if (node != null) {
        gpus[slot].numa = node
        gpus[slot].numaSource = raw.numaSource
      } else if (importing) check(!Object.hasOwn(raw, 'numa') && !Object.hasOwn(raw, 'numaSource'))
      if (path) gpus[slot].pciPath = path.slice()
      else if (importing) check(!Object.hasOwn(raw, 'pciPath'))
    }
    const pairs = new Set<string>()
    const links: Link[] = []
    for (const raw of r.links) {
      const { from, to, kind, forward, reverse } = record(raw, linkKeys, importing)
      check(integer(from, 1023) && integer(to, 1023) && from !== to)
      check(cards.has(from) && cards.has(to))
      const key = from < to ? from + '-' + to : to + '-' + from
      check(!pairs.has(key))
      pairs.add(key)
      check(typeof kind === 'string' && topology.test(kind))
      const nv = kind.startsWith('NV')
      if (nv) check(cards.get(from)?.vendor === 'NVIDIA' && cards.get(to)?.vendor === 'NVIDIA')
      // A PCIe topology label cannot identify the destination of a GPU's
      // aggregate RX/TX counters. Preserve explicit NVLink rates only.
      if (importing && !nv) check(forward == null && reverse == null)
      links.push({
        from,
        to,
        kind,
        forward: nv ? metric(forward ?? null, maxRate) : null,
        reverse: nv ? metric(reverse ?? null, maxRate) : null,
      })
    }
    // Keep empty frames within a recording to represent telemetry gaps.
    result.push({ remoteTs, interval, gpus, links })
  }
  check(cardCount > 0)
  return result
}

/** Optional attachment. Trace times are Unix microseconds, remote samples use milliseconds. */
export function exportHardware(
  samples: Sample[],
  host: string,
  startUs: number,
  endUs: number,
): TraceHardware | undefined {
  if (
    !host ||
    !Number.isFinite(startUs) ||
    !Number.isFinite(endUs) ||
    startUs < firstMs * 1000 ||
    endUs >= lastMs * 1000 ||
    startUs > endUs
  )
    return
  let previous = 0
  let before: Sample | undefined
  const selected: Sample[] = []
  for (const row of samples) {
    if (
      row.host !== host ||
      row.demo ||
      row.source === 'MockProvider' ||
      !timestamp(row.remoteTs) ||
      !intervals.has(row.interval)
    )
      continue
    // Match the live alignment policy: a clock jump anywhere on this host
    // makes the mapping ambiguous. Never repair a jump by sorting.
    if (row.remoteTs <= previous) return
    previous = row.remoteTs
    const time = previous * 1000
    if (time < startUs) before = startUs - time <= row.interval * 1_000_000 ? row : undefined
    else if (time <= endUs) {
      selected.push(row)
      if (selected.length > maxFrames) return
    }
  }
  if (before) selected.unshift(before)
  if (!selected.length) return
  try {
    return { version: 1, samples: frames(selected, false) }
  } catch {
    // Do not silently truncate an invalid or over-budget attachment.
    return undefined
  }
}

/** Pass only the value of the optional top-level mikufluxHardware property. */
export function readHardware(value: unknown): Sample[] | undefined {
  if (value === undefined) return
  const block = record(value, ['version', 'samples'], true)
  check(block.version === 1 && Array.isArray(block.samples))
  return frames(block.samples, true).map(({ remoteTs, interval, gpus, links }) => ({
    host: 'recording',
    source: 'MikuFlux',
    ts: remoteTs,
    remoteTs,
    interval,
    gpus,
    links,
    user: null,
    processes: null,
    system: null,
  }))
}
