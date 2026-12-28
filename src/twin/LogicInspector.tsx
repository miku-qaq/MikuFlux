import { useMemo, useState } from 'react'
import { ArrowUpRight, Box, ChevronRight, Layers } from 'lucide-react'
import { fmt, gib, idle } from '../model'
import { modelName } from '../deviceNames'
import { Meter } from '../ui'
import type { Sample } from '../types'
import type { Job } from '../views/jobs'
import { entryBadge, logEntries } from '../views/jobLog'
import { logicalPlan, type LogicalDevice } from './logicalPlan'
import './logic-inspector.css'

interface Props {
  sample: Sample
  device?: number
  zh: boolean
  select: (index: number) => void
  processes: () => void
  onJob?: (job: Job) => void
}

// Keep this identity tied to the displayed sample, including during playback.
// The selected device already has its own name and UUID above the CPU row.
export function HardwareModels({
  sample,
  zh,
  cpuOnly = false,
}: Pick<Props, 'sample' | 'zh'> & { cpuOnly?: boolean }) {
  const missing = zh ? '型号未采集' : 'Model unavailable'
  const cpu = modelName(sample.system?.cpuModel)
  const groups = new Map<string, { type: string; name: string; indices: number[] }>()
  if (!cpuOnly) {
    for (const g of sample.gpus) {
      const type = g.vendor === 'Ascend' ? 'NPU' : 'GPU'
      const name = modelName(g.name)
      const key = type + '/' + name
      if (!groups.has(key)) groups.set(key, { type, name, indices: [] })
      groups.get(key)!.indices.push(g.index)
    }
  }
  return (
    <dl className="mf-hw-models">
      <div>
        <dt>CPU</dt>
        <dd className="mf-cpu-model" data-missing={!cpu}>
          {cpu || missing}
        </dd>
      </div>
      {Array.from(groups, ([key, { type, name, indices }]) => (
        <div key={key}>
          <dt>{type}</dt>
          <dd>
            <span className="mf-device-model" data-missing={!name}>
              {name || missing}
            </span>
            {indices.length > 1 && <b> × {indices.length}</b>}
            {groups.size > 1 && (
              <small>
                {type} {indices.sort((a, b) => a - b).join(', ')}
              </small>
            )}
          </dd>
        </div>
      ))}
    </dl>
  )
}

// The process list, hardware and log must all belong to the selected sample.
// The phase describes a written record and need not be executing at this time.
function logSummary(job: Job, now: number | undefined, zh: boolean) {
  const o = job.observation
  if (
    o.scope !== 'owner' ||
    o.output !== 'file' ||
    o.step == null ||
    !Number.isSafeInteger(o.step) ||
    o.step < 0 ||
    o.logAt == null ||
    o.logAt <= 0 ||
    now == null ||
    o.logAt > now ||
    o.stepScope === 'mismatch' ||
    (o.rank != null && o.stepScope !== 'matched')
  )
    return
  const entry = o.phase || o.route ? o : logEntries(o)?.at(-1)
  const stale = now - o.logAt >= 60_000
  const label = stale ? (zh ? '旧日志' : 'Old log') : zh ? '日志' : 'Log'
  const stage =
    entry?.step === o.step && (entry.phase || entry.route)
      ? entryBadge(
          { step: o.step, phase: entry.phase, route: entry.route, activeLayer: entry.activeLayer },
          zh,
        )
      : ''
  return { stale, label, step: o.step, stage }
}

function Lane({
  device,
  sample,
  single,
  select,
  zh,
  onJob,
}: Pick<Props, 'sample' | 'select' | 'zh' | 'onJob'> & {
  device: LogicalDevice
  single: boolean
}) {
  const { gpu, pids, jobs } = device
  const [expanded, setExpanded] = useState(false)
  const noun = (gpu.vendor === 'Ascend' ? 'NPU ' : 'GPU ') + gpu.index
  const cutoff = single ? 4 : 2
  const empty = (() => {
    if (pids == null) return zh ? '进程未采集' : 'No process data'
    if (pids.length) return ''
    if (idle(sample, gpu)) return zh ? '空闲' : 'Idle'
    return zh ? '无可见进程' : 'No visible PID'
  })()
  const byPid = new Map(jobs.map((j) => [j.process.pid, j]))
  const ids = [...byPid.keys(), ...(pids ?? []).filter((pid) => !byPid.has(pid))]
  return (
    <div className="mf-logic-lane" data-gpu={gpu.index}>
      {!single && (
        <button type="button" className="node-row mf-logic-card" onClick={() => select(gpu.index)}>
          <span>
            <b>{noun}</b>
            {empty && sample.processes != null && <small>{empty}</small>}
            <strong>{fmt(gpu.util, '%')}</strong>
            <span>{gib(gpu.memUsed)} GiB</span>
          </span>
          <Meter value={gpu.util} />
        </button>
      )}
      {single && pids != null && empty && <span className="mf-logic-empty">{empty}</span>}
      {ids.length > 0 && (
        <div className="mf-logic-processes">
          {ids.slice(0, expanded ? undefined : cutoff).map((pid) => {
            const job = byPid.get(pid)
            const o = job?.observation
            const rank = o?.scope === 'owner' ? o.rank : undefined
            const log = job && logSummary(job, sample.remoteTs, zh)
            const sm =
              gpu.vendor === 'NVIDIA' &&
              o?.smAt != null &&
              sample.remoteTs != null &&
              o.smAt <= sample.remoteTs &&
              o.smAt > 0 &&
              sample.remoteTs - o.smAt <= 5000
                ? o.sm
                : undefined
            const title = (zh ? '进入任务孪生' : 'Open job twin') + ' · ' + noun + ' · PID ' + pid
            const row = (
              <>
                <span className="mf-logic-pid">
                  <b>PID {pid}</b>
                  {rank != null ? (
                    <span>Rank {rank}</span>
                  ) : (
                    o?.scope === 'owner' && o.family && <span>{o.family}</span>
                  )}
                  {sm != null ? (
                    <strong>SM {fmt(sm, '%')}</strong>
                  ) : (
                    job?.process.memory != null && <span>{gib(job.process.memory)} GiB</span>
                  )}
                  {job && onJob && <ArrowUpRight size={14} />}
                </span>
                {log && (
                  <span className="mf-logic-step" data-stale={log.stale}>
                    <span>{log.label}</span>
                    <b>Step {log.step}</b>
                    {log.stage && <span>{log.stage}</span>}
                  </span>
                )}
              </>
            )
            return job && onJob ? (
              <button
                type="button"
                className="mf-logic-job"
                key={job.key}
                data-gpu={gpu.index}
                data-pid={pid}
                title={title}
                onClick={() => onJob(job)}
              >
                {row}
              </button>
            ) : (
              <div key={pid} className="mf-logic-job" data-gpu={gpu.index} data-pid={pid}>
                {row}
              </div>
            )
          })}
          {ids.length > cutoff && (
            <button
              className="mf-logic-more"
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded
                ? zh
                  ? '收起'
                  : 'Show fewer'
                : zh
                  ? '展开其余 ' + (ids.length - cutoff) + ' 项'
                  : 'Show ' + (ids.length - cutoff) + ' more'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export function LogicInspector({ sample, device, zh, processes, select, onJob }: Props) {
  const { devices } = useMemo(() => logicalPlan(sample), [sample])
  const single = device != null
  const lanes = single ? devices.filter((d) => d.gpu.index === device) : devices
  const count = lanes.some((d) => d.pids == null)
    ? undefined
    : new Set(lanes.flatMap((d) => d.pids ?? [])).size
  const caption =
    count == null
      ? zh
        ? '进程未采集'
        : 'No process data'
      : count + (zh ? ' 进程' : count === 1 ? ' process' : ' processes')
  const title = zh ? '打开进程列表' : 'Show process list'
  return (
    <section className="mf-logic-inspector">
      <h4>
        {single ? <Layers /> : <Box />}
        <span title={single ? undefined : sample.host}>
          {single ? (zh ? '关联进程' : 'Device processes') : sample.host}
        </span>
        <button type="button" title={title} onClick={processes}>
          {caption} <ChevronRight />
        </button>
      </h4>
      {!single && <HardwareModels sample={sample} zh={zh} />}
      {lanes.map((d) => (
        <Lane key={d.slot + '/' + d.gpu.index} device={d} {...{ sample, single, zh, select, onJob }} />
      ))}
    </section>
  )
}
