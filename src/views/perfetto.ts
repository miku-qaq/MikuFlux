// Offline subset of perfetto.protos.Trace. Field numbers and the accepted
// clock/sequence semantics are documented in docs/perfetto.md.
const maxBytes = 96 * 1024 * 1024
const maxTracks = 65_536
const maxString = 16_384
const maxUint64 = (1n << 64n) - 1n
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const empty = new Uint8Array()
type Value = bigint | Uint8Array | null
type Message = Record<number, Value | undefined>

function invalid(): never {
  throw new Error('format')
}
function unsupported(): never {
  throw new Error('perfetto')
}
function limit(): never {
  throw new Error('large')
}

// No generic recursion or untrusted array/length allocation. Submessages are
// bounded views of their enclosing message. Unknown fixed fields are skipped.
class Reader {
  pos = 0
  data: Uint8Array
  constructor(bytes: Uint8Array) {
    this.data = bytes
  }
  varint() {
    if (this.data[this.pos] < 128) return BigInt(this.data[this.pos++])
    let n = 0n
    for (let shift = 0n; shift <= 63n; shift += 7n) {
      const byte = this.data[this.pos++]
      if (byte === undefined || (shift === 63n && byte > 1)) invalid()
      n |= BigInt(byte & 127) << shift
      if (byte < 128) return n
    }
    return invalid()
  }
  *fields(): Generator<[number, Value]> {
    while (this.pos < this.data.length) {
      const tag = Number(this.varint())
      if (tag < 8 || tag > 0xffffffff) invalid()
      const id = tag >>> 3,
        wire = tag & 7
      if (wire === 0) yield [id, this.varint()]
      else if (wire === 2 || wire === 1 || wire === 5) {
        const len = wire === 2 ? Number(this.varint()) : wire === 1 ? 8 : 4
        const start = this.pos
        if (len > this.data.length - start) invalid()
        this.pos += len
        yield [id, wire === 2 ? this.data.subarray(start, this.pos) : null]
      } else invalid()
    }
  }
}
function integer(value: Value | undefined) {
  if (value === undefined || typeof value === 'bigint') return value
  return invalid()
}
function bytes(value: Value | undefined) {
  if (value === undefined) return empty
  if (value instanceof Uint8Array) return value
  return invalid()
}
function text(value: Value | undefined) {
  if (value === undefined) return undefined
  const data = bytes(value)
  if (data.length > maxString) limit()
  try {
    return decoder.decode(data)
  } catch {
    return invalid()
  }
}
function single(msg: Message, key: number, value: Value) {
  if (msg[key] !== undefined) invalid()
  msg[key] = value
}
function message(value: Value | undefined, keys: number[]) {
  const msg: Message = {}
  for (const [id, v] of new Reader(bytes(value)).fields()) {
    if (keys.includes(id)) single(msg, id, v)
  }
  return msg
}
function oneof(msg: Message, keys: number[]) {
  if (keys.filter((k) => msg[k] !== undefined).length > 1) invalid()
}

type Clock = { unit: bigint; base?: bigint }
type Slice = { track: bigint; name: string; cat: string; start: bigint; domain: string }
type Sequence = {
  cleared: boolean
  lost: boolean
  names: Map<bigint, string>
  categories: Map<bigint, string>
  clocks: Map<bigint, Clock>
  track: bigint
  clock: bigint
  open: Map<bigint, (Slice | undefined)[]>
}
function sequence(): Sequence {
  return {
    cleared: false,
    lost: false,
    names: new Map(),
    categories: new Map(),
    clocks: new Map(),
    track: 0n,
    clock: 6n,
    open: new Map(),
  }
}

function clocks(data: Value, s: Sequence) {
  for (const [id, v] of new Reader(bytes(data)).fields()) {
    if (id !== 1) continue
    const c = message(v, [1, 2, 3, 4])
    const key = integer(c[1])
    const unit = integer(c[4]) ?? 1n
    const incremental = !!integer(c[3])
    if (key === undefined || key === 0n) continue
    if (key < 64n) {
      if (incremental || unit !== 1n) unsupported()
      continue
    }
    if (key > 127n) continue
    const timestamp = integer(c[2])
    const previous = s.clocks.get(key)
    if (
      unit === 0n ||
      (previous && (previous.unit !== unit || (previous.base !== undefined) !== incremental))
    )
      unsupported()
    if (incremental && timestamp === undefined) s.clocks.delete(key)
    else s.clocks.set(key, { unit, base: incremental ? timestamp : undefined })
  }
}

// Advance on every packet carrying this clock, even non-TrackEvent packets.
// User clocks are sequence-local; equal numeric IDs across writers do not
// establish a shared origin. No implicit primary-clock conversion.
function packetTime(p: Message, s: Sequence, sequenceId: bigint) {
  const timestamp = integer(p[8])
  if (timestamp === undefined) return
  const clock = integer(p[58]) ?? s.clock
  if ((clock >= 1n && clock <= 6n) || clock === 11n) return { time: timestamp, domain: String(clock) }
  const custom = sequenceId ? s.clocks.get(clock) : undefined
  if (!custom) return
  if (custom.base !== undefined) custom.base += timestamp
  const time = (custom.base ?? timestamp) * custom.unit
  if (time > maxUint64) unsupported()
  return { time, domain: sequenceId + '/' + clock }
}

function decodeEvent(data: Value, s: Sequence) {
  const e: Message = {}
  const categories: string[] = []
  let size = 0,
    known = true
  function category(name?: string) {
    if (name === undefined) known = false
    size += name?.length ?? 0
    if (size > maxString || categories.length >= 64) limit()
    categories.push(name ?? '')
  }
  for (const [id, v] of new Reader(bytes(data)).fields()) {
    if (id === 22) category(text(v))
    else if (id === 3) {
      if (v instanceof Uint8Array) {
        const packed = new Reader(v)
        while (packed.pos < v.length) category(s.categories.get(packed.varint()))
      } else category(s.categories.get(integer(v)!))
    } else if ([1, 9, 10, 11, 16, 23].includes(id)) single(e, id, v)
  }
  oneof(e, [10, 23])
  const iid = integer(e[10])
  const name = iid === undefined ? text(e[23]) : s.names.get(iid)
  return {
    kind: integer(e[9]),
    track: integer(e[11]) ?? s.track,
    name,
    named: e[10] !== undefined || e[23] !== undefined,
    valid: known && e[1] === undefined && e[16] === undefined,
    cat: categories.join(','),
  }
}

type Descriptor = { name?: string; pid?: string; tid?: string; parent?: bigint; conflict?: boolean }
function descriptor(data: Value, tracks: Map<bigint, Descriptor>) {
  const d = message(data, [1, 2, 3, 4, 5, 10, 13])
  const uuid = integer(d[1])
  if (uuid === undefined) return
  oneof(d, [2, 10, 13])
  const proc = message(d[3], [1, 6])
  const thread = message(d[4], [1, 2, 5])
  const pid = integer(thread[1]) ?? integer(proc[1])
  const tid = integer(thread[2])
  const name = text(d[2]) ?? text(d[10]) ?? text(d[13]) ?? text(thread[5]) ?? text(proc[6])
  const next: Descriptor = {
    pid: pid !== undefined && pid <= 0x7fffffffn ? String(pid) : undefined,
    tid: tid !== undefined && tid <= 0x7fffffffffffffffn ? String(tid) : undefined,
    name,
    parent: d[3] === undefined && d[4] === undefined ? integer(d[5]) : undefined,
  }
  const old = tracks.get(uuid)
  if (old && (old.conflict || old.pid !== next.pid || old.tid !== next.tid || old.parent !== next.parent))
    next.conflict = true
  if (old && !name) next.name = old.name
  if (proc[1] !== undefined && thread[1] !== undefined && proc[1] !== thread[1]) next.conflict = true
  tracks.set(uuid, next)
  if (tracks.size > maxTracks) limit()
}

function micros(time: bigint) {
  const whole = time / 1000n
  if (whole > BigInt(Number.MAX_SAFE_INTEGER)) unsupported()
  return Number(whole) + Number(time % 1000n) / 1000
}

export function decodePerfetto(data: Uint8Array): { traceEvents: unknown[]; skipped: number } {
  if (data.length > maxBytes) limit()
  const sequences = new Map<bigint, Sequence>()
  const tracks = new Map<bigint, Descriptor>()
  const completed: (Slice & { end: bigint })[] = []
  let packets = 0,
    skipped = 0,
    strings = 0,
    expanded = 0,
    pending = 0,
    events = 0
  let domain: string | undefined, machine: bigint | undefined
  function discard(s: Sequence) {
    for (const stack of s.open.values()) {
      skipped += stack.length
      pending -= stack.length
    }
    s.open.clear()
  }
  function intern(data: Value, s: Sequence) {
    for (const [key, v] of new Reader(bytes(data)).fields()) {
      if (key !== 1 && key !== 2) continue
      if (++strings > 250_000) limit()
      const entry = message(v, [1, 2])
      const iid = integer(entry[1]),
        name = text(entry[2])
      if (!iid || name === undefined) continue
      const table = key === 1 ? s.categories : s.names
      if (table.has(iid) && table.get(iid) !== name) unsupported()
      table.set(iid, name)
    }
  }

  for (const [field, v] of new Reader(data).fields()) {
    if (field !== 1) invalid()
    if (++packets > 1_000_000) limit()
    const p = message(v, [6, 8, 10, 11, 12, 13, 41, 42, 50, 58, 59, 60, 98, 133])
    if (p[50] !== undefined || p[133] !== undefined) unsupported()
    oneof(p, [6, 11, 60])
    const sequenceId = integer(p[10]) ?? 0n
    if (sequenceId > 0xffffffffn) invalid()
    const host = integer(p[98]) ?? 0n
    if (machine !== undefined && machine !== host) unsupported()
    machine = host
    let s = sequences.get(sequenceId)
    if (!s) {
      if (sequences.size >= 16_384) limit()
      s = sequence()
      sequences.set(sequenceId, s)
    }
    const flags = integer(p[13]) ?? 0n
    const loss = !!integer(p[42])
    const clear = !!(flags & 1n) || !!integer(p[41])
    if (loss || clear) {
      if (loss) discard(s)
      s.cleared = clear && !!sequenceId
      s.lost = !clear
      s.track = 0n
      s.clock = 6n
      s.clocks.clear()
      s.names.clear()
      s.categories.clear()
    }
    if (s.lost || ((flags & 2n) !== 0n && !s.cleared)) {
      s.lost = true
      if (p[11] !== undefined) skipped++
      discard(s)
      continue
    }
    const time = packetTime(p, s, sequenceId)
    if (p[6] !== undefined) clocks(p[6], s)
    if (p[60] !== undefined) descriptor(p[60], tracks)
    if (p[12] !== undefined && sequenceId) intern(p[12], s)
    if (p[11] !== undefined) {
      if (++events > 500_000) limit()
      const e = decodeEvent(p[11], s)
      expanded += e.cat.length + (e.name?.length ?? 0)
      if (expanded > 64 * 1024 * 1024) limit()
      const stack = s.open.get(e.track)
      if (e.kind === 1n) {
        const next = stack ?? []
        if (next.length >= 1024 || ++pending > maxTracks) limit()
        // Keep an invalid begin as a sentinel: its end must never consume
        // a valid outer begin on the same track.
        next.push(
          e.valid && time && e.name?.trim()
            ? { track: e.track, name: e.name, cat: e.cat, start: time.time, domain: time.domain }
            : undefined,
        )
        s.open.set(e.track, next)
      } else if (e.kind === 2n && stack?.length) {
        const begin = stack.pop()
        pending--
        if (!stack.length) s.open.delete(e.track)
        if (
          !begin ||
          !time ||
          !e.valid ||
          time.domain !== begin.domain ||
          begin.start >= time.time ||
          (e.named && e.name !== begin.name)
        )
          skipped++
        else {
          if (domain !== undefined && begin.domain !== domain) unsupported()
          domain = begin.domain
          completed.push({ ...begin, end: time.time })
        }
      } else skipped++
    }
    if (p[59] !== undefined) {
      if (!sequenceId) unsupported()
      const defaults = message(p[59], [11, 58])
      s.clock = integer(defaults[58]) ?? 6n
      s.track = integer(message(defaults[11], [11])[11]) ?? 0n
    }
  }
  if (!packets) invalid()
  skipped += pending
  const traceEvents: unknown[] = []
  for (const e of completed) {
    const descriptor = tracks.get(e.track)
    const parent = descriptor?.parent === undefined ? undefined : tracks.get(descriptor.parent)
    const ts = micros(e.start),
      dur = micros(e.end - e.start)
    if (descriptor?.conflict || parent?.conflict || ts + dur <= ts) {
      skipped++
      continue
    }
    const uuid = String(e.track)
    traceEvents.push({
      ph: 'X',
      name: e.name,
      cat: e.cat,
      ts,
      dur,
      pid: descriptor?.pid ?? parent?.pid,
      tid: descriptor?.tid ?? 'track:' + uuid,
      args: { track_uuid: uuid, track_name: descriptor?.name },
    })
  }
  if (!traceEvents.length) unsupported()
  return { traceEvents, skipped }
}
