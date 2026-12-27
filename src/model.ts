import type { GPU, Host, Num, Sample } from './types.ts'
const physicalGPU = /^GPU-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
export const gpuIdentity = (id?: string | null) => (id && physicalGPU.test(id) ? id.toLowerCase() : undefined)
export const deviceLabel = (id: string) => (gpuIdentity(id) ? id.slice(0, 12) + '…' + id.slice(-4) : id)
export const stamp = (ts?: number) => (ts ? new Date(ts).toTimeString().slice(0, 8) : '—')
export const avg = (values: Num[]) => {
  const arr = values.filter((v): v is number => v != null && Number.isFinite(v))
  return arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : null
}
export const fmt = (n?: Num, unit = '', dec = 0) =>
  n == null || !Number.isFinite(n) ? '—' : n.toFixed(dec) + unit
export const gib = (m?: Num) => (m == null ? '—' : (m / 1024).toFixed(1))
export const rate = (n?: Num) =>
  n == null ? '—' : n >= 1000 ? fmt(n / 1000, ' GB/s', 1) : fmt(n, ' MB/s', n < 10 ? 1 : 0)
export const percent = (used?: Num, total?: Num) => (used != null && total ? (used / total) * 100 : null)
export const idle = (s: Sample, g: GPU) =>
  g.util != null &&
  g.util < 5 &&
  (percent(g.memUsed, g.memTotal) ?? 100) < 5 &&
  s.processes !== null &&
  !s.processes.some((p) => p.gpu === g.index)
export const online = (h: Host) => h.status === 'online' && !!h.sample
// Only act on the explicit process-to-device mapping. Several ranks may
// share a device, and visible device ordinals in a job may be remapped.
export function torchDevice(s?: Sample) {
  if (!s?.processes || s.demo) return
  const ids = new Set(
    s.processes
      .filter((p) => p.framework === 'pytorch' || p.framework === 'pytorch-autograd')
      .map((p) => p.gpu),
  )
  if (ids.size === 1) return s.gpus.find((g) => ids.has(g.index))
}
export function summary(s?: Sample) {
  const g = s?.gpus || []
  return {
    count: g.length,
    idle: s?.processes == null ? null : g.filter((v) => idle(s, v)).length,
    util: avg(g.map((v) => v.util)),
    mem: avg(g.map((v) => percent(v.memUsed, v.memTotal))),
  }
}
export function nearestBefore(history: Sample[], at: number) {
  let lo = 0,
    hi = history.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (history[mid].ts <= at) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}
export function lookup(history: Sample[], at: number) {
  const point = history[nearestBefore(history, at)]
  return point && at - point.ts <= point.interval * 1500 ? point : undefined
}
export function merge(history: Sample[], incoming: Sample[], from: number) {
  const map = new Map<number, Sample>()
  for (const part of [incoming, history]) for (const row of part) if (row.ts >= from) map.set(row.ts, row)
  return [...map.values()].sort((a, b) => a.ts - b.ts)
}
export function append(history: Sample[], s: Sample, span: number) {
  if (history.length && s.ts <= history[history.length - 1].ts) return merge(history, [s], s.ts - span)
  const drop = nearestBefore(history, s.ts - span)
  const next = history.slice(drop + 1)
  next.push(s)
  return next
}
export const csv = (rows: Sample[]) => {
  const fields = [
    'index',
    'uuid',
    'name',
    'vendor',
    'util',
    'memUsed',
    'memTotal',
    'memUtil',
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
  ] as const
  const header =
    'timestamp_ms,host,source,index,uuid,name,vendor,util_pct,mem_used_MiB,mem_total_MiB,mem_activity_pct,temp_C,power_W,power_limit_W,clock_MHz,mem_clock_MHz,pcie_rx_MBps,pcie_tx_MBps,nvlink_rx_MBps,nvlink_tx_MBps,ecc'
  function cell(value: unknown) {
    let s = String(value ?? '')
    if (typeof value === 'string' && /^[\s]*[=+@-]/.test(s)) s = "'" + s
    return '"' + s.replaceAll('"', '""') + '"'
  }
  return [
    header,
    ...rows.flatMap((s) =>
      s.gpus.map((g) => [s.ts, s.host, s.source, ...fields.map((f) => g[f])].map(cell).join(',')),
    ),
  ].join('\r\n')
}
