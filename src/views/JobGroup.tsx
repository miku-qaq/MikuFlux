import { useState } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, Network } from 'lucide-react'
import type { Lang, Sample } from '../types'
import { fmt } from '../model'
import type { Job } from './jobs'
import { groupAt, type Dispatch, type RankLane } from './jobGroup.ts'
import './job-group.css'

interface Props {
  sample: Sample
  job: Job
  peers: Sample[]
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

function Members({
  job,
  lang,
  onJump,
  members,
  hosts,
}: Pick<Props, 'job' | 'lang' | 'onJump'> & {
  members: RankLane[]
  hosts: number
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
        const title = [
          'Rank ' + rank,
          sample.host,
          device,
          'PID ' + other.process.pid,
          label + ' ' + value,
        ].join(' · ')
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

export default function JobGroup({ sample, job, peers, lang, onJump }: Props) {
  const group = groupAt(sample, job, peers)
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
        <Members key={job.key} {...{ job, lang, onJump, members: group.members, hosts: group.hosts }} />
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
