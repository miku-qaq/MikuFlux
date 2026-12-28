import type { Observation, Sample } from '../types.ts'
import { jobsAt, type Job } from './jobs.ts'

interface Rank {
  rank: number
  world: number
}

export interface RankLane {
  sample: Sample
  job: Job
  rank: number
  sm?: number
}

export type Dispatch = NonNullable<Observation['route']> & {
  source: number
  step: number
  target?: RankLane
}

interface FileStep {
  step: number
  age: number
  total?: number
}

export type WorkerStep =
  | { state: 'missing' | 'mismatch' | 'conflict' }
  | (FileStep & { state: 'current' | 'stale' | 'unverified'; delta?: number })

export interface RankProgress {
  workers: Map<number, { devices: number; reading: WorkerStep }>
  current: number
  totalConflict: boolean
  spread?: number
}

export type Group = Rank & { dispatch?: Dispatch } & (
    | { state: 'unlinked' | 'conflict' }
    | { state: 'joined'; members: RankLane[]; seen: number; hosts: number; progress: RankProgress }
  )

function fileStep(o: Observation, remote?: number): FileStep | undefined {
  const { step, logAt, total } = o
  if (
    o.output !== 'file' ||
    step == null ||
    !Number.isSafeInteger(step) ||
    step < 0 ||
    logAt == null ||
    !Number.isSafeInteger(logAt) ||
    logAt < 1 ||
    remote == null ||
    !Number.isSafeInteger(remote) ||
    logAt > remote ||
    (total != null && (!Number.isSafeInteger(total) || total < Math.max(1, step)))
  )
    return
  return { step, age: remote - logAt, total }
}

function workerStep({ sample, job }: RankLane): WorkerStep {
  const o = job.observation
  const log = fileStep(o, sample.remoteTs)
  if (!log) return { state: 'missing' }
  if (o.stepScope === 'mismatch') return { state: 'mismatch' }
  if (o.stepScope !== 'matched') return { ...log, state: 'unverified' }
  return { ...log, state: log.age >= 60_000 ? 'stale' : 'current' }
}

// A process can own multiple GPUs. Only compare one unambiguous, explicitly
// rank-tagged update per worker. No interpolated progress or cross-host clock.
function rankProgress(members: RankLane[]): RankProgress {
  const workers: RankProgress['workers'] = new Map()
  for (const member of members) {
    const reading = workerStep(member)
    const worker = workers.get(member.rank)
    if (!worker) {
      workers.set(member.rank, { devices: 1, reading })
      continue
    }
    worker.devices++
    const prior = worker.reading
    if (
      reading.state !== prior.state ||
      ('step' in reading &&
        'step' in prior &&
        (reading.step !== prior.step || reading.total !== prior.total || reading.age !== prior.age))
    ) {
      worker.reading = { state: 'conflict' }
    }
  }
  let current = 0,
    low = Infinity,
    high = 0,
    total: number | undefined
  let totalConflict = false
  for (const { reading } of workers.values()) {
    if (reading.state !== 'current') continue
    current++
    low = Math.min(low, reading.step)
    high = Math.max(high, reading.step)
    if (reading.total != null) {
      if (total != null && total !== reading.total) totalConflict = true
      total = reading.total
    }
  }
  if (total != null && high > total) totalConflict = true
  if (current < 2 || totalConflict) return { workers, current, totalConflict }
  for (const { reading } of workers.values()) {
    if (reading.state === 'current') reading.delta = reading.step - high
  }
  return { workers, current, totalConflict, spread: high - low }
}

// One reported record, including a possible explicit zero. The output file
// may be buffered or unchanged across polls, so it never defines a rate.
function latestDispatch(o: Observation, chosen: Rank, remote?: number): Dispatch | undefined {
  const { route } = o
  const record = fileStep(o, remote)
  if (!route || !record || o.stepScope === 'mismatch') return
  const { expert, peer, tokens } = route
  if (
    !Number.isSafeInteger(peer) ||
    peer < 0 ||
    peer >= chosen.world ||
    !Number.isSafeInteger(expert) ||
    expert < 0 ||
    expert > 65535 ||
    !Number.isSafeInteger(tokens) ||
    tokens < 0 ||
    tokens > 2147483647
  )
    return
  return { source: chosen.rank, step: record.step, expert, peer, tokens }
}

function rankOf(o: Observation): Rank | undefined {
  const { rank, world } = o
  if (
    o.scope === 'owner' &&
    world != null &&
    Number.isSafeInteger(world) &&
    world >= 2 &&
    world <= 65536 &&
    rank != null &&
    Number.isSafeInteger(rank) &&
    rank >= 0 &&
    rank < world
  )
    return { rank, world }
}

function processSM(s: Sample, j: Job) {
  const { sm, smAt } = j.observation
  if (
    j.gpu.vendor === 'NVIDIA' &&
    sm != null &&
    Number.isFinite(sm) &&
    sm >= 0 &&
    sm <= 100 &&
    smAt != null &&
    s.remoteTs != null &&
    smAt <= s.remoteTs &&
    s.remoteTs - smAt <= 5000
  )
    return sm
}

// The caller supplies only online peers while following live data. Compare Mac
// receipt times, never server clocks. History and paused views pass no peers.
function contemporaries(current: Sample, peers: Sample[]) {
  const rows = new Map<string, Sample>()
  for (const s of peers) {
    if (s.demo || s.host === current.host || !s.host) continue
    const gap = Math.abs(s.ts - current.ts)
    const interval = Math.min(s.interval, current.interval, 10)
    if (!(interval > 0 && gap <= 1500 * interval)) continue
    const prev = rows.get(s.host)
    if (!prev || s.ts > prev.ts) rows.set(s.host, s)
  }
  return [current, ...rows.values()]
}

// An explicit destination Rank can still own multiple devices. Resolve
// a jump only after grouping and only when the destination is unambiguous.
export function destination(members: RankLane[], source: number, peer: number) {
  if (source === peer) return
  const targets = members.filter((m) => m.rank === peer)
  if (targets.length === 1) return targets[0]
}

// Only an explicit run identifier can link workers. Inconsistent declarations
// veto that link even if they came from a different host or a second GPU.
export function groupAt(sample: Sample, job: Job, peers: Sample[]): Group | undefined {
  const chosen = rankOf(job.observation)
  if (!chosen || sample.demo) return
  const local = jobsAt(sample)
  const active = local.find((j) => j.key === job.key)?.observation
  const id = job.observation.runId
  if (
    !active ||
    active.scope !== 'owner' ||
    active.rank !== chosen.rank ||
    active.world !== chosen.world ||
    active.runId !== id
  )
    return
  const dispatch = latestDispatch(active, chosen, sample.remoteTs)
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) return { ...chosen, dispatch, state: 'unlinked' }

  const conflict = { ...chosen, dispatch, state: 'conflict' as const }
  const workers = new Map<number, string>()
  const declarations = new Map<string, string | number>()
  const members: RankLane[] = []
  const hosts = new Set<string>()
  const matches = (o?: Observation) => o?.scope === 'owner' && o.runId === id
  for (const s of contemporaries(sample, peers)) {
    const rows = s.processes?.filter((p) => matches(p.observation))
    if (!rows?.length) continue
    const lanes = (s === sample ? local : jobsAt(s)).filter((j) => matches(j.observation))
    // jobsAt drops ambiguous PID/device mappings. Don't silently hide a
    // conflicting declaration by treating a dropped lane as an absent rank.
    if (rows.length !== lanes.length) return conflict
    const processes = new Map<number, number>()
    for (const j of lanes) {
      const o = j.observation
      const r = rankOf(o)
      if (!r || r.world !== chosen.world) return conflict
      const { rank } = r
      const { pid } = j.process
      const key = JSON.stringify([s.host, pid, o.started])
      if (
        (workers.has(rank) && workers.get(rank) !== key) ||
        (processes.has(pid) && processes.get(pid) !== rank)
      )
        return conflict
      for (const field of ['family', 'tp', 'pp', 'dp', 'ep', 'cp'] as const) {
        const value = o[field]
        if (value == null) continue
        if (declarations.has(field) && declarations.get(field) !== value) return conflict
        declarations.set(field, value)
      }
      processes.set(pid, rank)
      workers.set(rank, key)
      hosts.add(s.host)
      members.push({ sample: s, job: j, rank, sm: processSM(s, j) })
    }
  }
  members.sort((a, b) => a.rank - b.rank || a.job.gpu.index - b.job.gpu.index)
  if (dispatch) {
    const target = destination(members, dispatch.source, dispatch.peer)
    if (target) dispatch.target = target
  }
  return {
    ...chosen,
    dispatch,
    state: 'joined',
    members,
    seen: workers.size,
    hosts: hosts.size,
    progress: rankProgress(members),
  }
}
