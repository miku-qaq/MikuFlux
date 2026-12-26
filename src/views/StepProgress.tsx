import { ArrowRight, ArrowLeft, RefreshCcw } from 'lucide-react'
import type { Lang } from '../types'
import { stepIndex, type Step } from './traceSteps'

export default function StepProgress({
  steps,
  cursor,
  lang,
  format,
  seek,
}: {
  steps: Step[]
  cursor: number
  lang: Lang
  format: (us: number) => string
  seek: (us: number) => void
}) {
  const z = lang === 'zh'
  const i = stepIndex(steps, cursor)
  const step = steps[i]
  if (!step) return null
  const { marker, number, phases } = step
  const label =
    cursor < marker.start
      ? z
        ? '下一步'
        : 'Next'
      : cursor >= marker.end
        ? z
          ? '已结束'
          : 'Ended'
        : z
          ? '训练步'
          : 'Step'
  const elapsed = (start: number, end: number) => Math.min(1, Math.max(0, (cursor - start) / (end - start)))
  const position = elapsed(marker.start, marker.end)
  return (
    <div className="tp-steps">
      <button className="tp-step" onClick={() => seek(marker.start)} title={marker.name}>
        <svg viewBox="0 0 40 40" width="40" height="40">
          <circle cx="20" cy="20" r="16" fill="none" stroke="var(--track)" strokeWidth="3" />
          <circle
            cx="20"
            cy="20"
            r="16"
            fill="none"
            stroke="var(--teal)"
            strokeWidth="3"
            pathLength="100"
            strokeDasharray={position * 100 + ' 100'}
            transform="rotate(-90 20 20)"
          />
          <text x="20" y="23" textAnchor="middle" fill="currentColor" fontSize="9">
            {Math.floor(position * 100)}%
          </text>
        </svg>
        <div>
          <strong>
            {label} {number}
          </strong>
          <small>{format(marker.end - marker.start)}</small>
        </div>
      </button>
      <div className="tp-path">
        {phases.map((phase, index) => {
          const op = phase.op
          const forward = op === 'Forward',
            backward = op === 'Backward'
          const Icon = forward ? ArrowRight : backward ? ArrowLeft : RefreshCcw
          const title = z ? (forward ? '前向传播' : backward ? '反向传播' : '优化器更新') : op
          const fill = elapsed(phase.start, phase.end)
          const active = cursor >= phase.start && cursor < phase.end
          return (
            <button
              key={index}
              className="tp-phase"
              aria-current={active ? 'step' : undefined}
              title={phase.name}
              onClick={() => seek(phase.start)}
              style={{ color: forward ? 'var(--teal)' : backward ? 'var(--blue)' : 'var(--purple)' }}
            >
              <span>
                <Icon size={15} />
                <strong>{title}</strong>
                <small>{format(phase.end - phase.start)}</small>
              </span>
              <i>
                <b style={{ width: fill * 100 + '%' }} />
              </i>
            </button>
          )
        })}
      </div>
    </div>
  )
}
