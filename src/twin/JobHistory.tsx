import { useMemo, useState, type MouseEvent } from 'react'
import { Activity } from 'lucide-react'
import { stamp } from '../model'
import type { Sample } from '../types'
import type { Job } from '../views/jobs'
import { closestReading, makeTrack, readHistory, windowMs, type Reading } from './jobHistoryData'

interface Props {
  sample: Sample
  task: Job
  history: Sample[]
  seek: (ts: number) => void
  z: boolean
}

function value(n: number | undefined, unit: string) {
  return n == null ? '—' : Number(n.toFixed(1)) + unit
}

export default function JobHistory({ sample, task, history, seek, z }: Props) {
  const rows = useMemo(() => readHistory(history, sample, task), [history, sample, task])
  const points = rows.filter((row) => row.sm != null || row.vram != null)
  const [focus, setFocus] = useState<number>()
  const selected = points.find((row) => row.ts === focus)
  const now = selected ?? rows.at(-1)
  const sm = makeTrack(rows, 'sm'),
    memory = makeTrack(rows, 'vram')
  const showSM = task.gpu.vendor === 'NVIDIA'
  const lanes = [
    ...(showSM ? [{ field: 'sm' as const, name: 'SM', track: sm, unit: '%' }] : []),
    { field: 'vram' as const, name: z ? '显存' : 'VRAM', track: memory, unit: ' MiB' },
  ]
  function locate(e: MouseEvent<HTMLButtonElement>): Reading | undefined {
    const rect = e.currentTarget.getBoundingClientRect()
    return closestReading(rows, sample.ts - windowMs * (1 - (e.clientX - rect.left) / rect.width))
  }
  if (!points.length || !now) return null
  const title = [
    z ? '进程采样 · 点击曲线回看，方向键选择采样点' : 'Process history · Click to seek or use arrow keys',
    showSM && 'SM 0–100%',
    memory.min != null &&
      (z ? '显存占用（自动缩放） ' : 'VRAM used (auto scale) ') +
        (memory.min === memory.max ? '' : value(memory.min, '–')) +
        value(memory.max, ' MiB'),
    z ? '按接收时间排列，断线表示缺测。' : 'Receipt times. Gaps indicate missing readings.',
  ]
    .filter(Boolean)
    .join('\n')
  const time = stamp(now.ts)
  return (
    <section className="mf-js-history">
      <header title={title}>
        <Activity size={13} />
        {z ? '进程历史' : 'Process history'}
        <small>
          {points.length} {z ? '帧' : points.length === 1 ? 'sample' : 'samples'}
        </small>
        <time data-picked={!!selected}>{time}</time>
      </header>
      <div className="mf-jh-tracks">
        <div>
          {lanes.map(({ name, field }) => (
            <span key={field} className={'mf-jh-' + field}>
              {name}
            </span>
          ))}
        </div>
        <button
          type="button"
          aria-label={[
            z ? '定位进程采样' : 'Seek to process sample',
            time,
            ...lanes.map(({ name, field, unit }) => name + ' ' + value(now[field], unit)),
          ].join(' · ')}
          onMouseMove={(e) => setFocus(locate(e)?.ts)}
          onMouseLeave={() => setFocus(undefined)}
          onBlur={() => setFocus(undefined)}
          onClick={(e) => {
            // A new live sample can shift the axis between hover and click.
            // Keep the jump bound to the measurement printed in the header.
            const row = selected ?? (e.detail === 0 ? points.at(-1) : locate(e))
            if (row) seek(row.ts)
          }}
          onKeyDown={(e) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
            e.preventDefault()
            const i = selected ? points.indexOf(selected) : points.length - 1
            const next =
              e.key === 'Home'
                ? 0
                : e.key === 'End'
                  ? points.length - 1
                  : i + (e.key === 'ArrowLeft' ? -1 : 1)
            setFocus(points[Math.max(0, Math.min(points.length - 1, next))].ts)
          }}
        >
          {lanes.map(({ field, track }) => (
            <svg
              key={field}
              aria-hidden
              className={'mf-jh-' + field}
              viewBox="0 0 100 24"
              preserveAspectRatio="none"
            >
              <path
                d={track.path}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.35"
                vectorEffect="non-scaling-stroke"
              />
              {track.dots.map((dot) => (
                <circle
                  key={dot.ts}
                  cx={dot.x}
                  cy={dot.y}
                  r={dot.ts === now.ts ? 2.35 : track.dots.length < 4 ? 1.85 : 1}
                  fill="currentColor"
                />
              ))}
            </svg>
          ))}
          {selected && <i style={{ left: selected.x + '%' }} />}
        </button>
        <div>
          {lanes.map(({ field, unit }) => (
            <output key={field} aria-live="off">
              {value(now[field], unit)}
            </output>
          ))}
        </div>
        <footer>
          <span>−60 s</span>
          <span>−30 s</span>
          <span>0 s</span>
        </footer>
      </div>
    </section>
  )
}
