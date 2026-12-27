import { Fragment, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ArrowUpDown,
  ChevronRight,
  Layers3,
  Search,
  UserRound,
  X,
} from 'lucide-react'
import type { Lang, Proc, Sample, ViewProps } from '../types'
import { calendarDay, clock, deviceName, display, elapsed, filterProcesses, processSummary } from './metrics'
import { Device, Empty, Source } from './shared'
import { jobsAt, type Job } from './jobs'
import './Processes.css'
import './process-jobs.css'

// Each row is a PID/device allocation. Count PIDs only once, and never turn an
// unreported allocation into zero or present a partial sum as the total.
function Allocation({ rows, lang }: { rows: Proc[]; lang: Lang }) {
  const z = lang === 'zh'
  const summary = processSummary(rows)
  return (
    <div className="vp-count">
      <span>
        <b>{summary.pids}</b> PID
      </span>
      <span>
        <b>{summary.devices}</b> {z ? '台设备' : 'devices'}
      </span>
      <span>
        {z ? '已知显存' : 'Reported memory'}{' '}
        <b>
          {display(summary.memory, 1)}
          {summary.memory != null && ' MiB'}
        </b>
      </span>
      {summary.missing > 0 && (
        <span className="vp-missing">
          {z ? summary.missing + ' 项显存未知' : summary.missing + ' memory values missing'}
        </span>
      )}
    </div>
  )
}

type OpenJob = (job: Job) => void
type Order = 'memory' | 'sm' | 'cpu'

function privateFields(job?: Job) {
  return job?.observation.scope === 'owner' ? job.observation : undefined
}

function modelLabel(job: Job, z: boolean) {
  const o = privateFields(job)
  return [o?.family, o?.layers ? o.layers + (z ? ' 层' : ' layers') : null].filter(Boolean).join(' · ')
}

function progress(job: Job) {
  const o = privateFields(job)
  if (o?.step == null || o.stepScope === 'mismatch') return ''
  return (
    'Step ' +
    o.step +
    (o.total != null ? '/' + o.total : '') +
    (o.loss != null ? ' · Loss ' + Number(o.loss.toPrecision(6)) : '')
  )
}

function JobLink({
  job,
  z,
  onJob,
  compact = false,
}: {
  job: Job
  z: boolean
  onJob?: OpenJob
  compact?: boolean
}) {
  const o = privateFields(job)
  const title = z ? '任务孪生' : 'Job twin'
  const model = modelLabel(job, z) || o?.launcher
  const detail = compact ? '' : progress(job) || (model && model !== o?.launcher ? o?.launcher : '')
  const caption = compact ? title : model || title
  const label = [title, deviceName(job.gpu), 'PID ' + job.process.pid, model, detail]
    .filter(Boolean)
    .join(' · ')
  if (!onJob)
    return model || detail ? (
      <span>
        {model}
        <small>{detail}</small>
      </span>
    ) : (
      <>—</>
    )
  return (
    <button type="button" className="vp-job" title={label} aria-label={label} onClick={() => onJob(job)}>
      <Layers3 size={15} />
      <span>
        <span className="vp-model">
          {caption} <ArrowUpRight size={12} />
        </span>
        {detail && <small className={o?.step != null ? 'vp-step' : undefined}>{detail}</small>}
      </span>
    </button>
  )
}

function percent(value?: number) {
  return value == null ? '—' : display(value, 2) + '%'
}

function incarnation(p: Proc) {
  return p.pid + '/' + (p.observation?.started ?? '')
}

function processRows(
  sample: Sample,
  jobs: Map<Proc, Job>,
  filters: Parameters<typeof filterProcesses>[1],
  scope: string,
  order: Order,
) {
  const groups = new Map<string, Proc[]>()
  for (const p of sample.processes ?? []) {
    const id = incarnation(p)
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id)!.push(p)
  }
  const multi = new Map<string, number>()
  for (const [id, list] of groups) {
    const count = new Set(list.map((p) => p.gpu)).size
    if (count > 1) multi.set(id, count)
  }
  // Bind a qualified number to its field. "Step 7" must not match PID 7
  // just because another step appears in the same row.
  const terms =
    filters.search
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .match(/(?:step|gpu|npu|pid) \d+\b|\S+/g) ?? []
  const rows = filterProcesses(sample, { ...filters, search: '' }).filter((p) => {
    const job = jobs.get(p)
    const o = privateFields(job)
    if (scope === 'job' && !job) return false
    if (scope === 'active' && (job?.observation.sm ?? 0) <= 0) return false
    if (scope === 'model' && !o?.family && !o?.layers) return false
    if (scope === 'step' && (o?.step == null || o.stepScope === 'mismatch')) return false
    if (scope === 'multi' && !multi.has(incarnation(p))) return false
    if (!terms.length) return true
    const key = [
      p.pid,
      p.user,
      p.name,
      p.command,
      p.framework,
      o?.launcher,
      o?.family,
      job && deviceName(job.gpu),
      job && progress(job),
      job && modelLabel(job, false),
      job && modelLabel(job, true),
    ]
      .join(' ')
      .toLowerCase()
    return terms.every((t) => {
      if (t.startsWith('step ')) return o?.stepScope !== 'mismatch' && t === 'step ' + o?.step
      if (t.startsWith('pid ')) return t === 'pid ' + p.pid
      if (/^[gn]pu /.test(t)) return !!job && t === deviceName(job.gpu).toLowerCase()
      return key.includes(t)
    })
  })
  if (order !== 'memory')
    rows.sort((a, b) => {
      const x = jobs.get(a)?.observation[order],
        y = jobs.get(b)?.observation[order]
      if (x == null || y == null) return Number(x == null) - Number(y == null)
      return filters.descending ? y - x : x - y
    })
  return { rows, groups, multi }
}

function ProcessDetail({
  allocations,
  jobs,
  onJob,
  sample,
  proc,
  lang,
  onFocus,
}: {
  allocations: Proc[]
  jobs: Map<Proc, Job>
  onJob?: OpenJob
  sample: Sample
  proc: Proc
  lang: Lang
  onFocus: (id: number) => void
}) {
  const z = lang === 'zh'
  const job = jobs.get(proc)
  const o = privateFields(job)
  return (
    <tr className="vp-detail">
      <td colSpan={jobs.size ? 10 : 7}>
        <div className="vp-head">
          <strong>
            PID {proc.pid} · {proc.name}
          </strong>
          <span>{proc.user || (z ? '用户未知' : 'Unknown user')}</span>
          <span>
            {z ? '运行时长' : 'Elapsed'} {elapsed(proc.elapsed)}
          </span>
          {proc.framework && (
            <span
              title={
                z ? '根据线程名识别，无法确认训练阶段' : 'Identified by thread name. Training phase unknown.'
              }
            >
              {proc.framework === 'pytorch-autograd' ? 'PyTorch · Autograd' : 'PyTorch'} ·{' '}
              {z ? '线程标记' : 'thread marker'}
            </span>
          )}
        </div>
        {o && (o.family || o.launcher || o.layers || o.step != null) && job && (
          <div className="vp-evidence">
            {[
              modelLabel(job, z),
              o.launcher,
              progress(job),
              o.logAt && (z ? '日志更新 ' : 'File updated ') + calendarDay(o.logAt) + ' ' + clock(o.logAt),
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
        )}
        <div className="vp-allocations">
          <span>{z ? '此 PID 的全部设备' : 'All devices for this PID'}</span>
          {allocations.map((p, i) => {
            const target = jobs.get(p)
            const card = sample.gpus.find((g) => g.index === p.gpu)
            return (
              <span key={i} className={target ? 'vp-target' : undefined} data-current={proc === p}>
                {card ? <Device gpu={card} lang={lang} onFocus={onFocus} /> : '#' + p.gpu}
                {display(p.memory, 1)}
                {p.memory != null && ' MiB'}
                {target && target.gpu.vendor === 'NVIDIA' && <span>SM {percent(target.observation.sm)}</span>}
                {target && onJob && <JobLink job={target} z={z} onJob={onJob} compact />}
              </span>
            )
          })}
        </div>
        <code>{proc.command || (z ? '命令不可见' : 'Command unavailable')}</code>
      </td>
    </tr>
  )
}

export default function Processes({
  lang,
  sample,
  onFocus,
  selected,
  onJob,
}: ViewProps & { onJob?: OpenJob }) {
  const z = lang === 'zh'
  const [search, setSearch] = useState('')
  const [gpu, setGPU] = useState('')
  const [user, setUser] = useState<string | null>('')
  const [self, setSelf] = useState(false)
  const [descending, setDescending] = useState(true)
  const [scope, setScope] = useState('')
  const [by, setBy] = useState<Order>('memory')
  const [open, setOpen] = useState('')
  if (!sample) return <Empty text={z ? '当前时间没有样本' : 'No sample at this time'} />
  const jobs = new Map(jobsAt(sample).map((job) => [job.process, job] as const))
  const observed = jobs.size > 0
  const order = observed ? by : 'memory'
  const { rows, groups, multi } = processRows(
    sample,
    jobs,
    { search, gpu, user, self, descending },
    scope,
    order,
  )
  const positions = new Map(sample.processes?.map((p, i) => [p, i] as const))
  const sortHeader = (key: Order, name: string, label: string, title?: string) => {
    const current = key === order
    const Icon = !current ? ArrowUpDown : descending ? ArrowDown : ArrowUp
    return (
      <th
        className={'vp-sort-' + key}
        aria-sort={current ? (descending ? 'descending' : 'ascending') : 'none'}
      >
        <button
          type="button"
          title={title ?? label}
          aria-label={label}
          onClick={() => {
            setBy(key)
            setDescending(current ? !descending : true)
          }}
        >
          {name} <Icon size={13} />
        </button>
      </th>
    )
  }
  const activeUser = self ? sample.user : user
  const users = new Set((sample.processes ?? []).map((p) => p.user || null))
  if (activeUser !== '') users.add(activeUser)
  const owners = [...users].filter((u): u is string => !!u).sort()
  const sort = z ? '按显存排序' : 'Sort by memory'
  const device = z ? '全部设备' : 'All devices'
  const owner = z ? '全部用户' : 'All users'
  const query = z ? '搜索 PID、用户、进程或命令' : 'Search PID, user, name or command'
  const hint = observed ? (z ? '搜索 PID、用户、模型或 Step' : 'PID, user, model, Step') : query
  const mine = z ? '只看自己' : 'Only mine'
  const filtered = !!(search || gpu || self || user !== '' || scope)
  function reset() {
    setScope('')
    setSearch('')
    setGPU('')
    setSelf(false)
    setUser('')
    setOpen('')
  }
  return (
    <section className="vx-root vx-processes" data-observed={observed}>
      <div className="vx-header">
        <h2>{z ? '计算进程' : 'Compute processes'}</h2>
        <div className="vx-source">
          <time>{calendarDay(sample.ts)}</time>
          <Source sample={sample} />
        </div>
      </div>
      <div className="vx-tools">
        <label className="vx-query">
          <Search size={15} />
          <input
            type="search"
            aria-label={hint}
            placeholder={hint}
            title={
              observed
                ? query + (z ? '，也可输入模型、框架和 Step' : ', also model, framework or Step')
                : query
            }
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <select aria-label={device} value={gpu} onChange={(e) => setGPU(e.target.value)}>
          <option value="">{device}</option>
          {sample.gpus.map((g) => (
            <option key={g.index} value={g.index}>
              {deviceName(g)}
            </option>
          ))}
          {gpu && !sample.gpus.some((g) => String(g.index) === gpu) && <option value={gpu}>#{gpu}</option>}
        </select>
        <select
          aria-label={owner}
          value={activeUser ?? ':'}
          disabled={self}
          onChange={(e) => setUser(e.target.value === ':' ? null : e.target.value)}
        >
          <option value="">{owner}</option>
          {owners.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
          {users.has(null) && (
            <option value=":">
              {self ? (z ? '采集用户未知' : 'Remote user unavailable') : z ? '用户未知' : 'Unknown user'}
            </option>
          )}
        </select>
        {(observed || scope || multi.size > 0) && (
          <select
            className="vp-filter"
            aria-label={z ? '任务筛选' : 'Filter tasks'}
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="">{z ? '全部任务' : 'All tasks'}</option>
            {(observed || (scope && scope !== 'multi')) && (
              <>
                <option value="job">{z ? '可查看孪生' : 'Job twin available'}</option>
                <option value="model">{z ? '有模型信息' : 'Model identified'}</option>
                <option value="step">{z ? '有训练步' : 'Step reported'}</option>
                <option value="active">SM &gt; 0%</option>
              </>
            )}
            <option value="multi">{z ? '跨卡 PID' : 'Multi-device PID'}</option>
          </select>
        )}
        <button
          type="button"
          className="vx-btn"
          aria-pressed={self}
          onClick={() => setSelf(!self)}
          title={sample.user ?? (z ? '采集用户未知' : 'Remote user unavailable')}
          disabled={!sample.user && !self}
        >
          <UserRound size={14} />
          {mine}
        </button>
      </div>
      {(sample.processes != null || filtered) && (
        <div className="vp-summary">
          {sample.processes != null && (
            <>
              <Allocation rows={rows} lang={lang} />
              <span>
                {z ? '设备记录' : 'Allocations'} {rows.length} / {sample.processes.length}
              </span>
            </>
          )}
          {filtered && (
            <button type="button" className="vp-clear" onClick={reset}>
              <X size={13} />
              {z ? '清空筛选' : 'Clear filters'}
            </button>
          )}
        </div>
      )}
      <div className="vx-scroll">
        <table className="vx-table vx-procs">
          <thead>
            <tr>
              <th>PID</th>
              <th>{z ? '设备' : 'Device'}</th>
              <th>{z ? '用户' : 'User'}</th>
              <th>{z ? '进程名' : 'Process'}</th>
              {sortHeader('memory', (z ? '显存' : 'Memory') + ' · MiB', sort)}
              {observed && (
                <>
                  {sortHeader(
                    'sm',
                    'SM',
                    z ? '按进程 SM 活动排序' : 'Sort by process SM activity',
                    z ? '进程 SM 实测，点击排序' : 'Measured process SM activity. Click to sort',
                  )}
                  {sortHeader(
                    'cpu',
                    'CPU',
                    z ? '按进程 CPU 排序' : 'Sort by process CPU',
                    z ? '单核为 100%，同一 PID 跨卡共享' : '100% per core. Shared by all devices of a PID',
                  )}
                  <th>{z ? '任务孪生' : 'Job twin'}</th>
                </>
              )}
              <th className="vp-elapsed">{z ? '运行时长' : 'Elapsed'}</th>
              <th className="vp-path">{z ? '命令' : 'Command'}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const job = jobs.get(p)
              const key =
                job?.key ??
                JSON.stringify([
                  sample.host,
                  incarnation(p),
                  p.gpu,
                  p.user,
                  p.name,
                  p.observation && positions.get(p),
                ])
              const allocations = groups.get(incarnation(p))!
              const o = job?.observation
              const active = key === open
              const toggle = () => setOpen(active ? '' : key)
              const card = sample.gpus.find((g) => g.index === p.gpu)
              return (
                <Fragment key={key}>
                  <tr data-pid={p.pid} data-gpu={p.gpu} data-selected={active || p.gpu === selected}>
                    <td>
                      <button
                        type="button"
                        className="vp-pid"
                        aria-expanded={active}
                        title={
                          z ? '查看此 PID 的全部设备和命令' : 'Show all devices and command for this PID'
                        }
                        onClick={toggle}
                      >
                        <ChevronRight size={13} />
                        <span>
                          {p.pid}
                          {multi.has(incarnation(p)) && (
                            <small>
                              {multi.get(incarnation(p))} {z ? '张卡' : 'devices'}
                            </small>
                          )}
                        </span>
                      </button>
                    </td>
                    <td>{card ? <Device gpu={card} lang={lang} onFocus={onFocus} /> : '#' + p.gpu}</td>
                    <td className="vx-copy" title={p.user || undefined}>
                      <button
                        type="button"
                        className="vp-user"
                        title={z ? '按此用户筛选' : 'Filter this user'}
                        onClick={() => {
                          setSelf(false)
                          setUser(p.user || null)
                        }}
                      >
                        {p.user || '—'}
                      </button>
                    </td>
                    <td className="vx-copy" title={p.name}>
                      {p.name}
                      {p.framework && (
                        <small>{p.framework === 'pytorch-autograd' ? 'PyTorch · Autograd' : 'PyTorch'}</small>
                      )}
                    </td>
                    <td>{display(p.memory, 1)}</td>
                    {observed && (
                      <>
                        <td
                          className="vp-sm"
                          title={
                            o?.smAt
                              ? (o.smSource === 'nvml' ? 'NVML' : 'pmon') + ' · ' + clock(o.smAt)
                              : undefined
                          }
                        >
                          {percent(o?.sm)}
                          {o?.sm != null && (
                            <div className="vp-fill">
                              <i style={{ width: o.sm + '%' }} />
                            </div>
                          )}
                        </td>
                        <td className="vp-cpu">{percent(o?.cpu)}</td>
                        <td className="vp-task">{job ? <JobLink job={job} z={z} onJob={onJob} /> : '—'}</td>
                      </>
                    )}
                    <td className="vp-elapsed">{elapsed(p.elapsed)}</td>
                    <td className="vp-path">
                      {p.command ? (
                        <button type="button" className="vx-command" aria-expanded={active} onClick={toggle}>
                          <span>{p.command}</span>
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                  {active && (
                    <ProcessDetail
                      allocations={allocations}
                      jobs={jobs}
                      onJob={onJob}
                      sample={sample}
                      proc={p}
                      lang={lang}
                      onFocus={onFocus}
                    />
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
        {!rows.length && (
          <Empty
            text={
              sample.processes == null
                ? z
                  ? '进程采集不可用'
                  : 'Process list unavailable'
                : self && !sample.user
                  ? z
                    ? '本次采样未提供采集用户名'
                    : 'No remote user in this sample'
                  : sample.processes.length
                    ? z
                      ? '没有符合条件的进程'
                      : 'No matching processes'
                    : z
                      ? '未发现计算进程'
                      : 'No compute processes detected'
            }
          />
        )}
      </div>
      <p className="vx-note">
        {observed
          ? z
            ? '点 PID 对照各卡，点任务进入孪生。SM 为进程级采样，CPU 按单核 100% 计算，跨卡不累加。Step 和 Loss 来自最近识别的训练日志。'
            : 'Click a PID to compare devices or a task to open its twin. SM is per process. CPU uses 100% per core and is shared across devices. Step and Loss come from the latest recognized log entry.'
          : z
            ? '同一 PID 可占用多张卡，按设备分别列出。点击 PID 查看全部设备及可见命令，点击用户名筛选。'
            : 'One row per PID and device. Click a PID to inspect all devices and the available command, or a user to filter.'}
      </p>
    </section>
  )
}
