import type { Sample } from '../types.ts'
import { verifiedProgress } from './stepReplay.ts'
import { jobsAt } from './jobs.ts'
import { logEntries, type LogEntry } from './jobLog.ts'

// A replay target is a verified frame, never an inferred end time. When
// pinned, the same PID on another device or after a restart does not match.
export function recentTraining(rows: Sample[], host: string, key?: string) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const s = rows[i]
    if (s.host !== host || s.demo || !s.processes?.some((p) => p.observation?.step != null)) continue
    for (const job of jobsAt(s)) {
      if (key && job.key !== key) continue
      const o = job.observation
      if (!verifiedProgress(o, s.remoteTs)) continue
      const entries = logEntries(o)
      if (entries?.length || o.loss != null || o.phase)
        return { job, ts: s.ts, step: entries?.at(-1)?.step ?? o.step }
    }
  }
}

// Only an exact suffix/prefix match within the same, advancing training
// run can advance the player. A repeated tail isn't a new event. If the
// entire window rolled over, require strictly newer step numbers.
export function firstNewEntry(prev: LogEntry[], next: LogEntry[]) {
  if (!prev.length || !next.length) return
  const before = prev.at(-1)!.step
  if (next.at(-1)!.step < before) return
  const equal = (a: LogEntry, b: LogEntry) =>
    a.step === b.step &&
    a.phase === b.phase &&
    a.activeLayer === b.activeLayer &&
    a.route?.peer === b.route?.peer &&
    a.route?.expert === b.route?.expert &&
    a.route?.tokens === b.route?.tokens
  for (let overlap = Math.min(prev.length, next.length); overlap > 0; overlap--) {
    if (prev.slice(-overlap).every((p, i) => equal(p, next[i])))
      return overlap === next.length ? undefined : overlap
  }
  const fresh = next.findIndex((entry) => entry.step > before)
  return fresh < 0 ? undefined : fresh
}
