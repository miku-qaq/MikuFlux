import type { GPU, Observation, Proc, Sample } from '../types.ts'

export interface Job {
  key: string
  gpu: GPU
  process: Proc
  observation: Observation
}

export function jobKey(s: Sample, p: Proc, gpu: GPU) {
  return JSON.stringify([
    s.host,
    p.pid,
    p.observation?.started,
    gpu.index,
    gpu.vendor,
    gpu.uuid ?? gpu.bus ?? gpu.name,
  ])
}

// A lane represents exactly one PID on one device, never a guessed distributed job.
// Keep duplicate mappings out rather than silently picking one memory or activity reading.
export function jobsAt(s?: Sample): Job[] {
  if (!s?.processes || s.demo) return []
  const gpuById = new Map(s.gpus.map((g) => [g.index, g]))
  const unique = new Map<string, Job | undefined>()
  for (const process of s.processes) {
    const gpu = gpuById.get(process.gpu),
      observation = process.observation
    if (!gpu || !observation || !Number.isSafeInteger(observation.started) || observation.started < 1)
      continue
    const key = jobKey(s, process, gpu)
    unique.set(key, unique.has(key) ? undefined : { key, gpu, process, observation })
  }
  return [...unique.values()]
    .filter((j): j is Job => !!j)
    .sort((a, b) => priority(b) - priority(a) || a.gpu.index - b.gpu.index || a.process.pid - b.process.pid)
}

export function priority({ observation: o, process: p }: Job) {
  if (o.scope === 'owner' && o.step != null && (o.loss != null || o.total != null)) return 5
  if (o.scope === 'owner' && (o.family || o.layers || o.launcher)) return 4
  if (p.framework && o.scope === 'owner') return 3
  if (p.framework === 'pytorch-autograd') return 2
  return p.framework ? 1 : 0
}

export interface Point {
  ts: number
  sm?: number
  mem?: number
  loss?: number
  step?: number
  cpu?: number
}

// Record intervals only when the cursor belongs to the exact same device and
// process incarnation. A repeated log tail or pmon capture isn't a new point.
export function recentJob(history: Sample[], current: Sample, job: Job) {
  const entries: { ts: number; observation: Observation }[] = []
  const from = current.ts - 60_000
  for (let i = history.length - 1; i >= 0; i--) {
    const s = history[i]
    if (s.ts >= current.ts) continue
    if (s.ts < from) break
    if (s.host !== current.host || s.demo) continue
    const gpu = s.gpus.find((g) => g.index === job.gpu.index)
    if (!gpu) continue
    const found = s.processes?.filter((p) => p.pid === job.process.pid && p.gpu === gpu.index)
    if (found?.length !== 1 || !found[0].observation || jobKey(s, found[0], gpu) !== job.key) continue
    entries.push({ ts: s.ts, observation: found[0].observation })
  }
  entries.reverse()
  entries.push({ ts: current.ts, observation: job.observation })
  let lastSM: number | undefined, lastStep: number | undefined
  const points: Point[] = []
  for (const { ts, observation: o } of entries) {
    const p: Point = { ts, cpu: o.cpu }
    if (o.smAt != null && o.smAt !== lastSM) {
      p.sm = o.sm
      p.mem = o.mem
      lastSM = o.smAt
    }
    if (o.scope === 'owner' && o.step != null && o.loss != null && o.step !== lastStep) {
      if (lastStep != null && o.step < lastStep)
        for (const point of points) {
          delete point.loss
          delete point.step
        }
      p.loss = o.loss
      p.step = o.step
      lastStep = o.step
    }
    points.push(p)
  }
  return points
}

// Preview the latest task only within its verified lifetime. Within two
// intervals the job scene can keep the camera and explicitly show a gap.
export function previewStart(rows: Sample[]) {
  let i = rows.length - 1
  if (i < 0) return undefined
  const last = rows[i]
  const key = jobsAt(last).find((j) => priority(j) > 0)?.key
  while (i > 0) {
    const prev = rows[i - 1]
    if (last.ts - prev.ts > 60_000 || rows[i].ts - prev.ts > prev.interval * (key ? 2000 : 1500)) break
    if (key && !jobsAt(prev).some((j) => j.key === key)) break
    i--
  }
  return rows[i].ts
}
