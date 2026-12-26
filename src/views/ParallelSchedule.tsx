import { useMemo, useState } from 'react'
import { ArrowUpRight, ChartGantt, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import type { Lang } from '../types'
import type { Span } from './traceParser'
import {
  peerDirection,
  scheduleAt,
  scheduleLanes,
  schedules,
  type Call,
  type CallKind,
  type Schedule,
} from './schedule'
import './parallel-schedule.css'

interface Props {
  events: Span[]
  range?: readonly [number, number]
  cursor: number
  lang: Lang
  seek: (n: number) => void
  inspect: (e: Span) => void
}

const names: Record<CallKind, [string, string, string]> = {
  forward: ['前向', 'Forward', 'F'],
  backward: ['反向', 'Backward', 'B'],
  send: ['发送', 'Send', 'S'],
  receive: ['接收', 'Receive', 'R'],
  exchange: ['收发', 'Send/Recv', 'P2P'],
  collective: ['集合通信', 'Collective', 'C'],
}
const stamp = (n: number) =>
  n >= 1e6 ? +(n / 1e6).toFixed(6) + ' s' : n >= 1000 ? +(n / 1000).toFixed(3) + ' ms' : +n.toFixed(3) + ' µs'
const active = (call: Call, us: number) => call.start <= us && us < call.end
const rank = (e: Span) => (e.rank ? 'Rank ' + e.rank : e.pid ? 'PID ' + e.pid : '—')
const stepLabel = (group: Schedule, z: boolean) =>
  group.step ? (z ? '训练步 ' : 'Step ') + group.step : z ? '未标训练步' : 'Unmarked step'
function description(call: Call, z: boolean) {
  const e = call.event
  const cropped = call.start !== e.start || call.end !== e.end
  return [
    peerDirection(call) || rank(e),
    e.microbatch && (z ? '微批 ' : 'MB ') + e.microbatch,
    e.name,
    cropped && (z ? '选区内 ' : 'Visible ') + stamp(call.start) + ' – ' + stamp(call.end),
    (cropped ? (z ? '原始 ' : 'Original ') : '') + stamp(e.start) + ' – ' + stamp(e.end),
    stamp(e.end - e.start),
  ]
    .filter(Boolean)
    .join(' · ')
}

const pageSize = 384

function TrackView({
  group,
  cursor,
  lang,
  seek,
  inspect,
  batch,
  byBatch,
}: Omit<Props, 'events' | 'range'> & {
  group: Schedule
  batch: string
  byBatch: boolean
}) {
  const [hover, setHover] = useState<Call>()
  const [picked, setPicked] = useState<Call>()
  const [page, setPage] = useState(0)
  const z = lang === 'zh'
  const calls = useMemo(
    () => (batch ? group.calls.filter((c) => c.event.microbatch === batch) : group.calls),
    [group, batch],
  )
  const pages = Math.ceil(calls.length / pageSize)
  const current = Math.min(page, pages - 1)
  const shown = useMemo(() => calls.slice(pageSize * current, pageSize * (current + 1)), [calls, current])
  const rows = useMemo(() => scheduleLanes(shown, byBatch), [shown, byBatch])
  const kinds = useMemo(() => new Set(shown.map((c) => c.kind)), [shown])
  const { start, end } = group
  const duration = end - start
  const pos = (at: number) => (100 * (at - start)) / duration + '%'
  const underPointer = hover && shown.includes(hover) ? hover : null
  const selected = picked && shown.includes(picked) && picked.start === cursor ? picked : null
  const detail = underPointer ?? selected ?? shown.findLast((c) => active(c, cursor))
  return (
    <>
      <div className="ps-grid">
        <div className="ps-row ps-axis">
          <span>{byBatch ? (z ? '微批 · Rank' : 'MB · Rank') : z ? '主机调用' : 'Host calls'}</span>
          <div>
            {[0, 1, 2, 3, 4].map((i) => (
              <time style={{ left: 25 * i + '%' }} key={i}>
                {stamp(start + (duration * i) / 4)}
              </time>
            ))}
          </div>
        </div>
        {rows.map((row) => {
          const first = row.tracks[0][0].event
          const label = rank(first)
          return (
            <div className="ps-row" key={row.key}>
              <div
                className="ps-label"
                title={[label, first.pid && 'PID ' + first.pid, first.device].filter(Boolean).join(' · ')}
              >
                {byBatch && <small>MB {row.batch ?? '—'}</small>}
                <b>{label}</b>
              </div>
              <div className="ps-tracks">
                {row.tracks.map((track, j) => (
                  <div className="ps-track" key={j}>
                    {track.map((call, i) => {
                      const e = call.event
                      const caption = description(call, z)
                      const short = e.op === 'All-Reduce' ? 'AR' : names[call.kind][2]
                      const full =
                        call.kind === 'collective' && e.op !== 'Other' ? e.op : names[call.kind][z ? 0 : 1]
                      return (
                        <button
                          type="button"
                          key={i}
                          className="ps-call"
                          data-kind={call.kind}
                          aria-label={caption}
                          aria-current={active(call, cursor) ? 'time' : undefined}
                          title={caption}
                          style={{
                            left: pos(call.start),
                            width: (100 * (call.end - call.start)) / duration + '%',
                          }}
                          onMouseEnter={() => setHover(call)}
                          onMouseLeave={() => setHover(undefined)}
                          onFocus={() => setHover(call)}
                          onBlur={() => setHover(undefined)}
                          onClick={() => {
                            setPicked(call)
                            seek(call.start)
                          }}
                        >
                          <span>
                            {full}
                            {e.microbatch && ' ' + e.microbatch}
                          </span>
                          <small>
                            {short}
                            {e.microbatch}
                          </small>
                        </button>
                      )
                    })}
                  </div>
                ))}
                {cursor >= start && cursor <= end && (
                  <i className="ps-cursor" style={{ left: pos(cursor) }} />
                )}
              </div>
            </div>
          )
        })}
      </div>
      <div className="ps-foot">
        <div className="ps-legend">
          {(Object.keys(names) as CallKind[])
            .filter((k) => kinds.has(k))
            .map((k) => (
              <span key={k} data-kind={k}>
                <i />
                {names[k][z ? 0 : 1]}
              </span>
            ))}
        </div>
        {pages > 1 && (
          <div className="ps-pager">
            <button
              type="button"
              aria-label={z ? '上一页' : 'Previous page'}
              disabled={!current}
              onClick={() => setPage(current - 1)}
            >
              <ChevronLeft size={14} />
            </button>
            {current + 1} / {pages}
            <button
              type="button"
              aria-label={z ? '下一页' : 'Next page'}
              disabled={current + 1 >= pages}
              onClick={() => setPage(current + 1)}
            >
              <ChevronRight size={14} />
            </button>
          </div>
        )}
        {detail ? (
          <button
            type="button"
            className="ps-inspect"
            title={description(detail, z) + (z ? ' · 查看原始事件' : ' · Inspect original event')}
            onClick={() => inspect(detail.event)}
          >
            <span>{description(detail, z)}</span>
            <ArrowUpRight size={13} />
          </button>
        ) : (
          <span>
            {z ? '点击色块定位，空白处无所选调用记录。' : 'Click a bar to seek. Gaps have no selected calls.'}
          </span>
        )}
      </div>
    </>
  )
}

export default function ParallelSchedule({ events, range, cursor, lang, seek, inspect }: Props) {
  const groups = useMemo(() => schedules(events, range), [events, range])
  const [key, setKey] = useState('')
  const [batch, setBatch] = useState('')
  const [byBatch, setByBatch] = useState(false)
  const [open, setOpen] = useState(true)
  const z = lang === 'zh'
  if (!groups.length) return null
  const current = scheduleAt(groups, cursor)
  const group = groups.find((g) => g.key === key) ?? current
  const selectedBatch = group.batches.includes(batch) ? batch : ''
  const hasBatches = group.batches.length > 0
  const split = byBatch && hasBatches && !selectedBatch
  return (
    <section className="ps-root">
      <div className="ps-head">
        <button type="button" className="ps-title" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChartGantt size={15} />
          {group.parallel}{' '}
          {hasBatches ? (z ? '微批调度' : 'Microbatches') : z ? '并行调用' : 'Parallel calls'}
          <ChevronDown size={13} />
        </button>
        {groups.length > 1 ? (
          <select
            aria-label={z ? '调度训练步' : 'Schedule step'}
            value={group.key === key ? key : ''}
            onChange={(e) => {
              const next = groups.find((g) => g.key === e.target.value)
              setKey(e.target.value)
              if (next)
                seek(next.calls.find((c) => c.event.microbatch === selectedBatch)?.start ?? next.start)
            }}
          >
            <option value="">
              {z ? '跟随' : 'Follow'} · {stepLabel(current, z)}
            </option>
            {groups.map((g) => (
              <option key={g.key} value={g.key}>
                {g.parallel} · {g.run || rank(g.calls[0].event)} · {stepLabel(g, z)}
              </option>
            ))}
          </select>
        ) : (
          <span>{stepLabel(group, z)}</span>
        )}
        {open && hasBatches && (
          <>
            <select
              aria-label={z ? '调度微批' : 'Schedule microbatch'}
              value={selectedBatch}
              onChange={(e) => {
                const value = e.target.value
                setBatch(value)
                const first = group.calls.find((c) => c.event.microbatch === value)
                if (first) seek(first.start)
              }}
            >
              <option value="">{z ? '全部微批' : 'All microbatches'}</option>
              {group.batches.map((id) => (
                <option key={id} value={id}>
                  {z ? '微批 ' : 'MB '}
                  {id}
                </option>
              ))}
            </select>
            {!selectedBatch && group.batches.length > 1 && (
              <div className="vx-segment">
                <button type="button" aria-pressed={!split} onClick={() => setByBatch(false)}>
                  {z ? '按 Rank' : 'By rank'}
                </button>
                <button type="button" aria-pressed={split} onClick={() => setByBatch(true)}>
                  {z ? '按微批' : 'By batch'}
                </button>
              </div>
            )}
          </>
        )}
        <small>
          {z ? '主机调用原始时间 · 未校准跨机时钟' : 'Recorded host times · independent machine clocks'}
        </small>
      </div>
      {open && (
        <TrackView
          key={JSON.stringify([group.key, selectedBatch])}
          {...{ group, cursor, lang, seek, inspect }}
          batch={selectedBatch}
          byBatch={split}
        />
      )}
    </section>
  )
}
