import { useMemo, useLayoutEffect, useRef } from 'react'
import {
  Play,
  Radio,
  Activity,
  ArrowLeft,
  Blocks,
  Cpu,
  ListFilter,
  Terminal,
  Waypoints,
  Info,
} from 'lucide-react'
import { cpuLabel, modelName } from '../deviceNames'
import { fmt, stamp } from '../model'
import { Select } from '../ui'
import type { Lang, Sample, Observation, Quality } from '../types'
import { useTheme } from '../theme'
import JobGroup from './JobGroup.tsx'
import { destination, groupAt, type Group } from './jobGroup.ts'
import StepHistory from './StepHistory.tsx'
import { verifiedProgress } from './stepReplay'
import type { ReviewRequest } from './StepTimeline'
import { entryTitle } from './jobLog'
import { stepCurve } from './stepHistoryData'
import { useFollowLog } from './useFollowLog'
import JobLogPlayer, { useLogPlayer } from './JobLogPlayer'
import JobScene from '../twin/JobScene'
import { recentJob, stepRate, type Job, type Point } from './jobs'
import './job-twin.css'

interface Props {
  live?: boolean
  motion?: boolean
  request?: ReviewRequest
  onNext?: () => void
  endChain?: () => void
  onStep?: (n?: number) => void
  resume?: { step: number; ts: number; open: () => void }
  gap: boolean
  sample: Sample
  history: Sample[]
  jobs: Job[]
  job?: Job
  lang: Lang
  animate: boolean
  reduced: boolean
  quality: Quality
  glow: boolean
  shadows: boolean
  peers: Sample[]
  onJump: (sample: Sample, job: Job) => void
  hints: boolean
  choose: (job: Job) => void
  board: () => void
  trace: () => void
  seek: (ts: number) => void
}
function time(ms: number) {
  return stamp(ms) + '.' + String(Math.trunc(ms) % 1000).padStart(3, '0')
}
const pretty = (value?: number) => (value == null ? '—' : Number(value.toPrecision(6)).toString())
const device = (job: Job) => (job.gpu.vendor === 'Ascend' ? 'NPU ' : 'GPU ') + job.gpu.index
const framework = (job: Job) => job.observation.launcher ?? (job.process.framework ? 'PyTorch' : undefined)
const title = (job: Job) => job.observation.family || framework(job) || job.process.name

function Trend({
  points,
  end,
  field,
  label,
  now,
  unit = '',
  seek,
  color,
  z,
}: {
  points: Point[]
  end: number
  field: 'sm' | 'mem' | 'loss' | 'cpu'
  label: string
  now?: number
  unit?: string
  seek: (ts: number) => void
  color: string
  z: boolean
}) {
  const rows = points.flatMap((p) => (p[field] == null ? [] : [{ ...p, value: p[field] }]))
  const max =
    field === 'loss'
      ? Math.max(...rows.map((r) => r.value))
      : field === 'cpu'
        ? Math.max(100, ...rows.map((r) => r.value))
        : 100
  const min = field === 'loss' ? Math.min(...rows.map((r) => r.value)) : 0
  const peak = rows.reduce<(typeof rows)[number] | undefined>(
    (a, b) => (!a || b.value >= a.value ? b : a),
    undefined,
  )
  return (
    <div className={'jt-trend jt-' + field} style={{ color }}>
      <header>
        <span>{label}</span>
        <b>
          {pretty(now)}
          {now != null && unit}
        </b>
      </header>
      {rows.length > 0 && (
        <div className="jt-plot">
          {rows.map((p) => {
            const percent = max === min ? 0.5 : (p.value - min) / (max - min)
            const name = [stamp(p.ts), p.step != null && 'Step ' + p.step, label, pretty(p.value) + unit]
              .filter(Boolean)
              .join(' · ')
            return (
              <button
                className="jt-point"
                key={p.ts}
                style={{ left: (p.ts - end + 60000) / 600 + '%', height: 5 + percent * 92 + '%' }}
                title={name}
                aria-label={name}
                onClick={() => seek(p.ts)}
              >
                <i />
              </button>
            )
          })}
          {peak && (
            <button className="jt-peak" title={z ? '定位峰值' : 'Locate peak'} onClick={() => seek(peak.ts)}>
              {field === 'loss' ? 'max.' : z ? '峰值' : 'Peak'} {pretty(peak.value)}
              {unit}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function LogEvents({ points, z, seek }: { points: Point[]; z: boolean; seek: Props['seek'] }) {
  const events = points.flatMap((point) => (point.record ? [{ ts: point.ts, ...point.record }] : []))
  if (!events.length) return null
  const phaseNames = z
    ? { forward: '前向', backward: '反向', optimizer: '更新' }
    : { forward: 'Forward', backward: 'Backward', optimizer: 'Update' }
  return (
    <div className="jt-events">
      <h4>
        {z ? '阶段采样' : 'Phase samples'}
        <small>{z ? '近 60 秒 · 最新在前' : '60 s · latest first'}</small>
      </h4>
      <div>
        {events.reverse().map(({ ts, phase, ordinal, step }) => (
          <button
            key={ts}
            data-phase={phase}
            onClick={() => seek(ts)}
            title={z ? '回到读到此条日志的采样时刻' : 'Jump to the sample that first observed this entry'}
          >
            <time>{stamp(ts)}</time>
            <span>#{step}</span>
            <b>
              {phaseNames[phase]}
              {ordinal != null && ' · L' + ordinal}
            </b>
          </button>
        ))}
      </div>
    </div>
  )
}

function configRows(o: Observation, z: boolean) {
  return [
    [z ? '层数' : 'Layers', o.layers],
    [z ? '隐藏维度' : 'Hidden', o.hidden],
    [z ? '注意力头' : 'Heads', o.heads],
    [z ? '专家数' : 'Experts', o.experts],
    [z ? '序列长度' : 'Sequence', o.seq],
    [z ? '批量' : 'Batch', o.batch],
    ['TP', o.tp],
    ['PP', o.pp],
    ['DP', o.dp],
    ['EP', o.ep],
    ['CP', o.cp],
  ] as const
}

function DevicePeers({ jobs, job, choose, z }: Pick<Props, 'jobs' | 'choose'> & { job: Job; z: boolean }) {
  // Same sample, same GPU only. Sharing a device says nothing about whether
  // these processes belong to the same training job or share an SM window.
  const lanes = jobs.filter((other) => other.gpu.index === job.gpu.index)
  if (lanes.length < 2) return null
  lanes.sort((a, b) => a.process.pid - b.process.pid)
  const nvidia = job.gpu.vendor === 'NVIDIA'
  return (
    <section className="jt-peers">
      <h4>
        <Cpu size={14} />
        {z ? '同卡进程' : 'On this device'} · {lanes.length}
        <small>{device(job)}</small>
      </h4>
      <div className="jt-peer-head">
        <span>PID</span>
        <span>{nvidia ? 'SM' : 'CPU'}</span>
        <span>{z ? '显存' : 'VRAM'}</span>
      </div>
      <div className="jt-peer-list">
        {lanes.map((other) => {
          const { process: p, observation: o } = other
          const activity = nvidia ? o.sm : o.cpu
          const current = other.key === job.key
          return (
            <button
              key={other.key}
              data-pid={p.pid}
              aria-current={current}
              title={title(other) + ' · PID ' + p.pid + (nvidia && o.smAt ? ' · ' + time(o.smAt) : '')}
              onClick={() => choose(other)}
            >
              <span>{p.pid}</span>
              <span>
                {nvidia && activity != null && (
                  <i aria-hidden>
                    <i style={{ width: activity + '%' }} />
                  </i>
                )}
                {fmt(activity, '%')}
              </span>
              <span>{fmt(p.memory, ' MiB')}</span>
            </button>
          )
        })}
      </div>
      <small>
        {z ? '点击切换进程，活动读数独立采样。' : 'Select a process. Activity is sampled separately.'}
      </small>
    </section>
  )
}

function Details({
  sample,
  job,
  jobs,
  choose,
  history,
  seek,
  z,
  hints,
  group,
  viewing,
  onJump,
  lang,
}: {
  sample: Sample
  job: Job
  jobs: Job[]
  choose: Props['choose']
  history: Sample[]
  group?: Group
  viewing?: number
  onJump: Props['onJump']
  lang: Lang
  seek: Props['seek']
  z: boolean
  hints: boolean
}) {
  const { process: p, observation: o } = job
  const points = useMemo(() => recentJob(history, sample, job), [history, sample, job])
  const rate = stepRate(points, sample.remoteTs)
  const age =
    o.logAt != null && sample.remoteTs != null ? Math.floor((sample.remoteTs - o.logAt) / 1000) : undefined
  const steps = points.filter((p) => p.step != null)
  const previous = steps.findLast((p) => p.step !== o.step)
  const params = configRows(o, z).filter(([, v]) => v != null)
  const own = o.scope === 'owner'
  const stats = { points, end: sample.ts, seek, z, unit: '%' }
  const message = !own
    ? o.scope === 'other'
      ? z
        ? '其他账号的任务。未读取启动参数或日志。'
        : 'Another account. No command arguments or logs read.'
      : z
        ? '无法确认进程归属，未读取启动参数或日志。'
        : 'Unknown process owner. No flags or logs read.'
    : !hints && !o.family && !params.length && o.step == null
      ? z
        ? '模型信息识别已关闭，可在设置中开启。'
        : 'Model hints are disabled in Settings.'
      : o.stepScope === 'mismatch'
        ? z
          ? '输出文件最近的步号属于其他 Rank，已排除。'
          : 'The latest logged step is for a different rank and is excluded.'
        : o.step != null && o.rank != null && !o.stepScope
          ? z
            ? '显示日志步号。记录未注明可核对的全局 Rank。'
            : 'The logged step has no verifiable global rank.'
          : o.step != null
            ? z
              ? '显示输出文件中最近识别到的训练步。'
              : 'Latest recognized step in the output file.'
            : o.output === 'file'
              ? z
                ? '输出文件中尚未识别到完整训练步。'
                : 'No complete training step recognized in the file.'
              : o.output === 'pipe' || o.output === 'tty'
                ? z
                  ? '输出指向终端或管道，未读取内容。'
                  : 'Terminal and pipe output are not read.'
                : z
                  ? '未发现可读的训练输出文件。'
                  : 'No readable training output file.'
  return (
    <aside className="jt-detail">
      <div className="jt-head">
        <Terminal size={15} />
        <b>{title(job)}</b>
        <span>{device(job)}</span>
      </div>
      <div className="jt-source">
        {p.framework === 'pytorch-autograd'
          ? 'PyTorch · Autograd'
          : framework(job) || (z ? '设备进程' : 'Device process')}
        <span>PID {p.pid}</span>
      </div>
      <div className="jt-row">
        <span>{z ? '进程显存' : 'Process memory'}</span>
        <b>{fmt(p.memory, ' MiB')}</b>
      </div>
      {p.elapsed != null && (
        <div className="jt-row">
          <span>{z ? '已运行' : 'Elapsed'}</span>
          <b>
            {Math.floor(p.elapsed / 3600)}h {Math.floor(p.elapsed / 60) % 60}m {Math.floor(p.elapsed) % 60}s
          </b>
        </div>
      )}
      {o.step != null && o.stepScope !== 'mismatch' && (
        <section className="jt-log">
          <div className="jt-row">
            <strong>
              {viewing != null && viewing !== o.step && (z ? '采样末步 · ' : 'Sample tail · ')}Step {o.step}
              {o.total != null && ' / ' + o.total}
            </strong>
            <span>
              {z ? '日志更新' : 'File update'} {stamp(o.logAt)}
            </span>
          </div>
          {o.total != null && <progress value={o.step} max={o.total} />}
          {age != null && age >= 60 && (
            <div className="jt-aged">
              {z
                ? '日志已有 ' + Math.floor(age / 60) + ' 分钟未更新'
                : 'Last log write ' + Math.floor(age / 60) + ' min ago'}
            </div>
          )}
          <Trend
            {...stats}
            field="loss"
            label={z ? 'Loss · 按采样时间' : 'Loss by sample time'}
            now={o.loss}
            unit=""
            color="var(--teal)"
          />
          <StepHistory key={job.key} observation={o} lang={lang} viewing={viewing} />
          {(previous || rate != null) && (
            <div className="jt-step-nav">
              {previous && (
                <button
                  title={z ? '跳到上一次观测到的不同步号' : 'Inspect previous distinct step'}
                  onClick={() => seek(previous.ts)}
                >
                  <ArrowLeft size={12} /> Step {previous.step}
                </button>
              )}
              {rate != null && (
                <span
                  className="jt-rate"
                  title={
                    z
                      ? '按近一分钟内不同步号对应的日志文件修改时间估算，可能受缓冲影响。'
                      : 'Estimated from log file updates in the last minute. Buffering may affect this value.'
                  }
                >
                  ≈ {Number(rate.toPrecision(3))} {z ? '步/分' : 'steps/min'}
                </span>
              )}
            </div>
          )}
          <LogEvents {...{ points, z, seek }} />
          {o.lr != null && (
            <div className="jt-row">
              <span>{z ? '当前学习率' : 'Current LR'}</span>
              <b>{pretty(o.lr)}</b>
            </div>
          )}
        </section>
      )}
      <JobGroup {...{ group, job, lang, onJump }} />
      <DevicePeers {...{ jobs, job, choose, z }} />
      {params.length > 0 && (
        <section>
          <h4>
            <Blocks size={13} />
            {o.config ? (z ? '启动与日志配置' : 'Flags and logged config') : z ? '启动参数' : 'Launch flags'}
          </h4>
          <dl>
            {params.map(([label, v]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      <section>
        <h4>
          <Activity size={14} />
          {z ? '进程活动' : 'Process activity'} <small>60 s</small>
        </h4>
        {job.gpu.vendor === 'NVIDIA' && (
          <>
            <Trend
              {...stats}
              field="sm"
              label={z ? 'SM 活动' : 'SM activity'}
              now={o.sm}
              color="var(--purple)"
            />
            <Trend
              {...stats}
              field="mem"
              label={z ? '显存活动' : 'Memory activity'}
              now={o.mem}
              color="var(--blue)"
            />
          </>
        )}
        <Trend
          {...stats}
          field="cpu"
          label={z ? 'CPU · 单核为 100%' : 'CPU · 100% per core'}
          now={o.cpu}
          color="var(--gold)"
        />
        <div className="jt-meta">
          {o.smAt != null ? (
            <div
              title={
                o.smSource === 'nvml'
                  ? z
                    ? '驱动记录的进程采样时间。未报告的进程活动保持缺测。'
                    : 'Process timestamp from the driver. Unreported activity remains unknown.'
                  : z
                    ? 'pmon 查询完成时的远端时间。进程与整卡采样窗口不同。'
                    : 'Remote pmon completion time. Device and process windows differ.'
              }
            >
              <span>{o.smSource === 'nvml' ? 'NVML' : 'nvidia-smi pmon'}</span>
              <time>{time(o.smAt)}</time>
            </div>
          ) : job.gpu.vendor === 'NVIDIA' ? (
            z ? (
              '暂无进程级 GPU 采样'
            ) : (
              'Process GPU metrics unavailable'
            )
          ) : (
            'Linux /proc'
          )}
          {sample.remoteTs != null && (
            <div>
              <span>{z ? '整机采样' : 'Host sample'}</span>
              <time>{time(sample.remoteTs)}</time>
            </div>
          )}
          {o.smAt != null && <small>{z ? '两路采样的统计窗口不同。' : 'Sampling windows differ.'}</small>}
        </div>
      </section>
      <section className="jt-evidence">
        <h4>
          <Info size={14} />
          {z ? '识别范围' : 'Data sources'}
        </h4>
        <p>{message}</p>
        {o.family && (
          <p>
            {o.config
              ? z
                ? '模型信息取自启动参数或日志中的配置。'
                : 'Model details come from flags or logged configuration.'
              : z
                ? '模型系列来自启动参数。'
                : 'Model family comes from launch flags.'}
          </p>
        )}
        <p>
          {z
            ? '日志按写入顺序展示。逐层执行时间需要算子追踪事件。'
            : 'Logs reflect write order. Layer timing requires trace events.'}
        </p>
      </section>
    </aside>
  )
}

export default function JobTwin({
  live = false,
  motion = true,
  resume,
  request,
  onNext,
  endChain,
  onStep,
  gap,
  sample,
  history,
  jobs,
  job,
  lang,
  animate,
  reduced,
  quality,
  glow,
  shadows,
  peers,
  onJump,
  hints,
  choose,
  board,
  seek,
  trace,
}: Props) {
  const theme = useTheme(),
    z = lang === 'zh'
  const select = (key: string) => {
    const row = jobs.find((j) => j.key === key)
    if (row) choose(row)
  }
  const scope = job?.observation
  const log = useLogPlayer(gap ? undefined : job)
  const follow = useFollowLog(job, log, live && motion && !gap)
  const wasLive = useRef(live)
  useLayoutEffect(() => {
    if (live && !wasLive.current) log?.move(log.last)
    wasLive.current = live
  }, [live])
  const viewing = log?.current.step
  const loss = useMemo(() => {
    if (!scope || viewing == null) return
    if (viewing === scope.step) return scope.loss
    return stepCurve(scope)?.points.find((p) => p.step === viewing)?.loss
  }, [scope, viewing])
  useLayoutEffect(() => {
    onStep?.(log?.current.step)
  }, [log?.current.step, onStep, job?.key])
  // A step selection is tied to the exact hardware sample that supplied the
  // log entries. It may replay a preceding step inside that sample's tail.
  useLayoutEffect(() => {
    if (!request || request.ts !== sample.ts || request.key !== job?.key || !log) return
    if (request.mode === 'halt') log.move(log.i)
    else if (request.mode !== 'manual') log.playStep(request.step)
  }, [request])
  // Dwell on the final event (including one-entry steps) before moving
  // the hardware cursor. A manual seek cancels the sequence immediately.
  const advance = useRef(onNext)
  useLayoutEffect(() => {
    advance.current = onNext
  })
  const atEnd = log && !log.playing && log.steps.find((s) => s.step === viewing)?.last === log.i
  useLayoutEffect(() => {
    if (request?.mode !== 'chain' || !atEnd || request.step !== viewing || !log || document.hidden) return
    const timer = window.setTimeout(() => {
      if (!document.hidden) advance.current?.()
    }, 950 / log.speed)
    return () => window.clearTimeout(timer)
  }, [request, atEnd, viewing, log?.batch, log?.speed])
  useLayoutEffect(() => {
    if (request?.mode !== 'chain') return
    const stop = () => {
      if (document.hidden) endChain?.()
    }
    document.addEventListener('visibilitychange', stop)
    return () => document.removeEventListener('visibilitychange', stop)
  }, [request, endChain])
  function inspectStep(step: number) {
    if (!request) seek(sample.ts)
    log?.playStep(step)
  }
  const group = useMemo(
    () => (!gap && job ? groupAt(sample, job, peers) : undefined),
    [sample, gap, job, peers],
  )
  const target =
    group?.state === 'joined' && log?.current.route
      ? destination(group.members, group.rank, log.current.route.peer)
      : undefined
  return (
    <div className="jt-root">
      <div className="jt-bar">
        <button className="jt-board" onClick={board}>
          <ArrowLeft size={14} />
          {z ? '整机' : 'Host'}
        </button>
        <b>{z ? '任务孪生' : 'Job twin'}</b>
        {jobs.length > 0 && (
          <Select
            label={z ? '选择设备进程' : 'Select device process'}
            items={[
              ...(!job ? [['', z ? '选择任务' : 'Choose job'] as const] : []),
              ...jobs.map((j) => [j.key, title(j) + ' · ' + device(j) + ' · PID ' + j.process.pid] as const),
            ]}
            value={job?.key ?? ''}
            onChange={select}
          >
            <ListFilter size={14} />
          </Select>
        )}
        {log && scope && (
          <div className="jt-now" data-phase={log.current.phase ?? 'route'}>
            <span>
              {follow.running
                ? z
                  ? '新日志'
                  : 'Incoming'
                : log.playing || log.i !== log.last
                  ? z
                    ? '回放'
                    : 'Replay'
                  : z
                    ? '日志'
                    : 'Log'}
            </span>
            <b>{entryTitle(log.current, scope.rank, z)}</b>
            {loss != null && (
              <span className="jt-now-loss">
                Loss <b>{pretty(loss)}</b>
              </span>
            )}
          </div>
        )}
        {!log && !gap && scope && verifiedProgress(scope, sample.remoteTs) && (
          <div className="jt-now" data-phase={scope.phase ?? 'scalar'}>
            <span>{z ? '日志' : 'Log'}</span>
            <b>
              {scope.phase
                ? entryTitle(
                    { step: scope.step, phase: scope.phase, activeLayer: scope.activeLayer },
                    scope.rank,
                    z,
                  )
                : 'Step ' + scope.step}
            </b>
            {scope.loss != null && (
              <span className="jt-now-loss">
                Loss <b>{pretty(scope.loss)}</b>
              </span>
            )}
          </div>
        )}
        {log && live && motion && (
          <button
            className="jt-follow"
            aria-pressed={follow.enabled}
            title={
              z
                ? '按写入顺序播放新记录。仅作日志回放，间距与实际耗时无关。'
                : 'Replay new log entries in order. Spacing does not indicate duration.'
            }
            onClick={follow.toggle}
          >
            <Radio size={14} />
            {z ? '跟随日志' : 'Follow log'}
          </button>
        )}
        <button onClick={trace} className="jt-trace">
          <Waypoints size={14} />
          {z ? '算子追踪' : 'Trace'}
        </button>
      </div>
      {job && scope ? (
        <div className="jt-body" data-gap={gap || undefined}>
          <div className="jt-visual" data-player={!!log}>
            <div className="jt-scene" aria-hidden={gap || undefined}>
              <JobScene
                key={job.key}
                history={history}
                sample={sample}
                task={job}
                seek={gap ? undefined : seek}
                gpu={job.gpu}
                job={scope}
                entry={log?.current}
                logIndex={log?.i}
                reviewing={log ? log.i !== log.last : false}
                destination={
                  target && {
                    title: [
                      z ? '查看目标进程' : 'View destination process',
                      target.sample.host,
                      device(target.job),
                      'PID ' + target.job.process.pid,
                    ].join(' · '),
                    jump: () => onJump(target.sample, target.job),
                  }
                }
                lang={lang}
                theme={theme}
                animate={animate && !gap}
                logAnimate={motion && !gap && (!!log?.playing || follow.running)}
                reduced={reduced}
                {...{ quality, glow, shadows }}
              />
            </div>
            {log && (
              <JobLogPlayer
                log={log}
                z={z}
                onInteract={(scrub) => {
                  if (live) follow.stop()
                  if (scrub && request?.mode === 'chain') endChain?.()
                }}
                onPlayStep={inspectStep}
              />
            )}
            <div className="jt-caption">
              <Cpu size={14} />
              <strong title={job.gpu.name}>{modelName(job.gpu.name) || device(job)}</strong>
              {!gap && modelName(sample.system?.cpuModel) && (
                <strong className="jt-cpu-model" title={sample.system?.cpuModel}>
                  CPU · {cpuLabel(sample.system?.cpuModel)}
                </strong>
              )}
              <span>
                {scope.layers != null
                  ? scope.config
                    ? z
                      ? '启动与日志配置 · 结构示意'
                      : 'Declared configuration · schematic'
                    : z
                      ? '层数来自启动参数 · 结构示意'
                      : 'Layer count from flags · schematic'
                  : z
                    ? '进程活动映射 · 层数未知'
                    : 'Process activity · layer count unknown'}
              </span>
            </div>
          </div>
          {gap ? (
            <aside role="status" className="jt-missing jt-gap">
              <Activity size={21} />
              <b>{z ? '历史缺测' : 'History gap'}</b>
              <span>
                {z ? '画面暂停于' : 'View held at'} {time(sample.ts)}
              </span>
            </aside>
          ) : (
            <Details
              {...{ sample, history, jobs, job, choose, z, seek, hints, group, onJump, lang, viewing }}
            />
          )}
        </div>
      ) : (
        <div className="jt-missing">
          <Cpu size={26} />
          {z
            ? '当前采样没有这个进程。可切换任务、查看整机或回到之前的时间。'
            : 'Process absent at this sample. Choose a job, open the host or seek back.'}
          {resume && (
            <button className="resume-training" onClick={resume.open}>
              <Play size={13} fill="currentColor" />
              {z ? '回看训练' : 'Last training'} · Step {resume.step} · {stamp(resume.ts)}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
