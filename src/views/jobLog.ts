import type { Observation } from '../types.ts'

export type LogEntry = NonNullable<Observation['events']>[number]

const index = (n: number | undefined, max = Number.MAX_SAFE_INTEGER): n is number =>
  n != null && Number.isSafeInteger(n) && n >= 0 && n <= max

// Retain file order, including repeated lines and multiple phases at one step.
// Do not splice polling windows or assign synthetic timestamps to buffered logs.
export function logEntries(o: Observation) {
  const { events, rank, world } = o
  if (
    !Array.isArray(events) ||
    !events.length ||
    events.length > 32 ||
    o.scope !== 'owner' ||
    o.output !== 'file' ||
    !index(o.logAt) ||
    !o.logAt ||
    !index(o.step) ||
    o.stepScope === 'mismatch'
  )
    return
  if (rank != null || world != null || o.runId != null || o.stepScope != null) {
    if (o.stepScope !== 'matched' || !index(world, 65536) || world < 2 || !index(rank, world - 1)) return
  }
  let last = 0
  for (const e of events) {
    if (!index(e?.step, o.step) || e.step < last) return
    last = e.step
    if (e.route) {
      if (
        e.phase != null ||
        e.activeLayer != null ||
        rank == null ||
        world == null ||
        !index(e.route.peer, world - 1) ||
        !index(e.route.expert, 65535) ||
        !index(e.route.tokens, 2147483647)
      )
        return
    } else {
      if (e.phase !== 'forward' && e.phase !== 'backward' && e.phase !== 'optimizer') return
      if (
        e.activeLayer != null &&
        (e.phase === 'optimizer' || !index(e.activeLayer, Math.min(65536, o.layers ?? 65536) - 1))
      )
        return
    }
  }
  // A trailing scalar loss can be newer. An explicit phase or route must
  // agree exactly with the last record on this sample.
  const end = events.at(-1)!
  if (o.phase && (end.step !== o.step || end.phase !== o.phase || end.activeLayer !== o.activeLayer)) return
  if (
    o.route &&
    (end.step !== o.step ||
      end.route?.peer !== o.route.peer ||
      end.route?.tokens !== o.route.tokens ||
      end.route?.expert !== o.route.expert)
  )
    return
  return events
}

// Swift dictionaries do not guarantee a stable key order across polls.
export function logBatch(key: string, o: Observation, entries: LogEntry[]) {
  return JSON.stringify([
    key,
    o.rank,
    o.world,
    o.runId,
    o.layers,
    o.logAt,
    entries.map(({ step, phase, activeLayer, route }) => [
      step,
      phase,
      activeLayer,
      route?.expert,
      route?.peer,
      route?.tokens,
    ]),
  ])
}

export function phaseTitle(phase: Observation['phase'], z: boolean) {
  if (phase === 'forward') return z ? '前向' : 'Forward'
  if (phase === 'backward') return z ? '反向' : 'Backward'
  if (phase === 'optimizer') return z ? '优化器更新' : 'Optimizer'
  return z ? '专家派发' : 'Dispatch'
}

export function entryTitle(entry: LogEntry, rank: number | undefined, z: boolean) {
  const { phase, activeLayer, route } = entry
  return [
    'Step ' + entry.step,
    phaseTitle(phase, z),
    activeLayer != null && (z ? '第 ' + (activeLayer + 1) + ' 层' : 'Layer ' + (activeLayer + 1)),
    route && 'R' + rank + ' → R' + route.peer,
    route && (z ? '专家 #' : 'Expert #') + route.expert,
    route && route.tokens + (route.tokens === 1 ? ' token' : ' tokens'),
  ]
    .filter(Boolean)
    .join(' · ')
}

export function entryBadge({ phase, activeLayer, route }: LogEntry, z: boolean) {
  if (route) return (z ? '派发' : 'MoE') + ' E' + route.expert
  if (phase === 'optimizer') return z ? '更新' : 'Update'
  const kind = z ? phaseTitle(phase, z) : phase === 'forward' ? 'Fwd' : 'Bwd'
  return kind + (activeLayer == null ? '' : ' L' + (activeLayer + 1))
}
