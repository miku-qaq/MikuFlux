import { useState } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, Network } from 'lucide-react'
import type { Lang, Sample } from '../types'
import { fmt } from '../model'
import { entryBadge, entryTitle } from './jobLog'
import type { Job } from './jobs'
import type { Group, Dispatch, RankLane, WorkerStep, RankProgress } from './jobGroup.ts'
import './job-group.css'

interface Props {
  group?: Group
  job: Job
  lang: Lang
  onJump: (sample: Sample, job: Job) => void
}

const pageSize = 6

function RouteRecord({ dispatch, lang, onJump }: Pick<Props, 'lang' | 'onJump'> & { dispatch: Dispatch }) {
  const z = lang === 'zh'
  const { source, peer, expert, step, tokens, target } = dispatch
  const jump =
    target &&
    [
      (z ? '查看目标 Rank ' : 'View destination rank ') + peer,
      target.sample.host,
      (target.job.gpu.vendor === 'NVIDIA' ? 'GPU ' : 'NPU ') + target.job.gpu.index,
      'PID ' + target.job.process.pid,
    ].join(' · ')
  return (
    <div className="jg-route">
      <div>
        <span>{z ? 'MoE · 最近派发记录' : 'MoE · Last logged dispatch'}</span>
        <span>Step {step}</span>
      </div>
      <div>
        <strong>
          R{source} →{' '}
          {target ? (
            <button
              className="jg-target"
              data-rank={peer}
              title={jump}
              aria-label={jump}
              onClick={() => onJump(target.sample, target.job)}
            >
              R{peer}
              <ArrowUpRight size={12} />
            </button>
          ) : (
            'R' + peer
          )}
        </strong>
        <span>
          {z ? '专家' : 'Expert'} #{expert}
        </span>
        <span>
          {tokens} {tokens === 1 ? 'token' : 'tokens'}
        </span>
      </div>
    </div>
  )
}

function WorkerProgress({ progress, world, z }: { progress: RankProgress; world: number; z: boolean }) {
  const { current, spread, totalConflict } = progress
  const info = z
    ? '仅比较近 60 秒内文件更新且 Rank 匹配的日志。步差为最大步号减最小步号。日志缓冲和采样时刻都会影响步差。'
    : 'Compares rank-matched logs updated within 60 seconds. Spread is the highest minus the lowest step. Buffering and sample timing can change it.'
  return (
    <div className="jg-progress" title={info}>
      <div>
        <span>
          {z ? '近 60 秒已核对' : 'Matched · 60 s'} {current}/{world}
        </span>
        <b className="jg-spread">
          {z ? '日志步差' : 'Step spread'} {spread ?? '—'}
        </b>
      </div>
      <i aria-hidden="true">
        <i style={{ width: (current / world) * 100 + '%' }} />
      </i>
      {totalConflict ? (
        <p>{z ? '日志总步数冲突，暂停比较。' : 'Inconsistent step totals. Comparison paused.'}</p>
      ) : (
        spread != null && (
          <p>
            {z ? 'Δ 相对最高日志步号，写入可能延迟。' : 'Δ vs highest logged step. Writes may be delayed.'}
          </p>
        )
      )}
    </div>
  )
}

function describeStep(reading: WorkerStep, z: boolean): string {
  switch (reading.state) {
    case 'missing':
      return z ? '暂无日志步号' : 'Step unavailable'
    case 'mismatch':
      return z ? '其他 Rank 的日志' : 'Different rank in log'
    case 'conflict':
      return z ? '同进程日志记录冲突' : 'Conflicting worker logs'
  }
  const value = 'Step ' + reading.step + (reading.total != null ? ' / ' + reading.total : '')
  const minutes = Math.floor(reading.age / 60_000)
  if (reading.state === 'unverified') return (z ? 'Rank 未核对' : 'Unverified rank') + ' · ' + value
  if (reading.state === 'stale') return value + ' · ' + minutes + (z ? ' 分钟前' : ' min ago')
  return value + (reading.delta == null ? '' : ' · Δ ' + reading.delta)
}

function Members({
  job,
  lang,
  onJump,
  members,
  hosts,
  progress,
  world,
}: Pick<Props, 'job' | 'lang' | 'onJump'> & {
  members: RankLane[]
  hosts: number
  progress: RankProgress
  world: number
}) {
  const z = lang === 'zh'
  const [chosen, setChosen] = useState<number>()
  const pages = Math.ceil(members.length / pageSize)
  const current = members.findIndex((m) => m.job.key === job.key)
  const page = Math.min(chosen ?? Math.floor(current / pageSize), pages - 1)
  const rows = members.slice(page * pageSize, (page + 1) * pageSize)
  const showSM = members.some((m) => m.job.gpu.vendor === 'NVIDIA')
  const label = showSM ? (z ? '进程 SM' : 'Process SM') : z ? '进程显存' : 'Process VRAM'
  return (
    <>
      <WorkerProgress {...{ progress, world, z }} />
      <div className="jg-label">
        <span>
          {hosts} {z ? '台主机' : hosts === 1 ? 'host' : 'hosts'}
        </span>
        <span>{label}</span>
      </div>
      {rows.map(({ sample, job: other, rank, sm }) => {
        const active = other.key === job.key
        const device = (other.gpu.vendor === 'NVIDIA' ? 'GPU ' : 'NPU ') + other.gpu.index
        const value = showSM ? fmt(sm, '%') : fmt(other.process.memory, ' MiB')
        const { reading, devices } = progress.workers.get(rank)!
        const step = describeStep(reading, z)
        // Each rank reports its own last line. Never claim these entries
        // happened concurrently or apply the local replay cursor to peers.
        const o = other.observation
        const record =
          reading.state === 'current' && (o.phase || o.route)
            ? { step: reading.step, phase: o.phase, activeLayer: o.activeLayer, route: o.route }
            : undefined
        const count = devices > 1 ? devices + (z ? ' 卡' : ' devices') : ''
        const title = [
          'Rank ' + rank,
          sample.host,
          device,
          'PID ' + other.process.pid,
          label + ' ' + value,
          step,
          record && entryTitle(record, rank, z),
          count,
        ]
          .filter(Boolean)
          .join(' · ')
        return (
          <button
            key={other.key}
            className="jg-member"
            data-rank={rank}
            title={title}
            aria-label={title}
            aria-current={active || undefined}
            disabled={active}
            onClick={() => onJump(sample, other)}
          >
            <b>R{rank}</b>
            <span>{sample.host}</span>
            <span>{device}</span>
            <strong>
              {value}
              {showSM && sm != null && (
                <i aria-hidden="true">
                  <i style={{ width: sm + '%' }} />
                </i>
              )}
            </strong>
            <span className="jg-step" data-state={reading.state}>
              <span>{step}</span>
              {record && (
                <span className="jg-phase" data-phase={record.phase ?? 'route'}>
                  {entryBadge(record, z)}
                </span>
              )}
              {count && <span>{count}</span>}
            </span>
          </button>
        )
      })}
      {pages > 1 && (
        <div className="jg-pages">
          <button
            disabled={page === 0}
            aria-label={z ? '上一页进程' : 'Previous workers'}
            onClick={() => setChosen(page - 1)}
          >
            <ChevronLeft size={14} />
          </button>
          {page + 1} / {pages}
          <button
            disabled={page === pages - 1}
            aria-label={z ? '下一页进程' : 'Next workers'}
            onClick={() => setChosen(page + 1)}
          >
            <ChevronRight size={14} />
          </button>
        </div>
      )}
    </>
  )
}

export default function JobGroup({ group, job, lang, onJump }: Props) {
  if (!group) return null
  const z = lang === 'zh'
  return (
    <section className="jg-group" data-state={group.state}>
      <h4>
        <Network size={14} />
        {z ? '分布式任务' : 'Distributed job'}
        <small className="jg-count">
          {group.state === 'joined'
            ? group.seen + ' / ' + group.world + ' ranks'
            : 'R' + group.rank + ' · World ' + group.world}
        </small>
      </h4>
      {group.dispatch && <RouteRecord dispatch={group.dispatch} lang={lang} onJump={onJump} />}
      {group.state === 'joined' ? (
        <Members
          key={job.key}
          {...{
            job,
            lang,
            onJump,
            members: group.members,
            hosts: group.hosts,
            progress: group.progress,
            world: group.world,
          }}
        />
      ) : (
        <p>
          {group.state === 'conflict'
            ? z
              ? 'Rank 或作业配置冲突，已暂停合并。'
              : 'Rank or configuration conflict. Grouping paused.'
            : z
              ? '缺少作业标识，未合并其他进程。'
              : 'No run ID. Workers shown separately.'}
        </p>
      )}
    </section>
  )
}
