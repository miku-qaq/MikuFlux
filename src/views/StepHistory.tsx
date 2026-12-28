import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { ChartNoAxesCombined } from 'lucide-react'
import type { Lang, Observation } from '../types'
import { nearestStep, scalePrecision, shortMetric, stepCurve, type StepCurve } from './stepHistoryData'
import './step-history.css'

interface Props {
  viewing?: number
  observation: Observation
  lang: Lang
}

export default function StepHistory({ observation, lang, viewing }: Props) {
  const curve = useMemo(() => stepCurve(observation), [observation])
  return curve ? (
    <Chart
      key={JSON.stringify([observation.started, observation.rank, observation.runId])}
      latest={curve}
      viewing={viewing}
      z={lang === 'zh'}
    />
  ) : null
}

interface Inspection {
  curve: StepCurve
  index: number
  keyboard: boolean
}

function Chart({ latest, z, viewing }: { latest: StepCurve; z: boolean; viewing?: number }) {
  // A single log poll can replace every point. Hold the whole batch while
  // examining it, but never keep an inspection across a step reset.
  const [held, inspect] = useState<Inspection>()
  const previous = useRef(latest.last)
  useLayoutEffect(() => {
    if (previous.current > latest.last) inspect(undefined)
    previous.current = latest.last
  }, [latest.last])
  const curve = held?.curve ?? latest
  const { points, path, first, last, hi, lo, start, end, delta } = curve
  const focused = viewing == null ? -1 : points.findIndex((p) => p.step === viewing)
  const index = held?.index ?? (focused < 0 ? points.length - 1 : focused)
  const point = points[index]
  const digits = scalePrecision(lo, hi)
  const label = z ? '按训练步查看 Loss' : 'Inspect loss by training step'
  const hint = z
    ? '悬停或按左右键查看日志。按 Esc 返回最新记录。'
    : 'Hover or use arrow keys to inspect. Esc returns to the latest entries.'
  const describe = [
    'Step ' + point.step,
    'Loss ' + (point.loss ?? '—'),
    (z ? '学习率 ' : 'Learning rate ') + (point.lr ?? '—'),
  ].join(' · ')
  const change = 'Step ' + start.step + ' → ' + end.step + ' · Loss ' + start.loss + ' → ' + end.loss
  function pointer(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    const next = nearestStep(curve, (100 * (e.clientX - rect.left)) / rect.width)
    if (held?.index !== next || held.keyboard) inspect({ curve, index: next, keyboard: false })
  }
  return (
    <div className="jt-step-history" data-held={!!held}>
      <header>
        <ChartNoAxesCombined size={13} />
        <span>{z ? 'Loss · 按步号' : 'Loss by step'}</span>
        <small>{held ? (z ? '查看中' : 'Held') : curve.count + (z ? ' 点' : ' pts')}</small>
        <span className="jsh-delta" title={change}>
          Δ {delta > 0 ? '+' : ''}
          {shortMetric(delta, 4)}
        </span>
      </header>
      <div className="jsh-chart">
        <div className="jsh-scale" aria-hidden>
          {lo === hi ? (
            <span title={String(lo)}>{shortMetric(lo, digits)}</span>
          ) : (
            <>
              <span title={String(hi)}>{digits ? shortMetric(hi, digits) : z ? '最高' : 'Max'}</span>
              <span title={String(lo)}>{digits ? shortMetric(lo, digits) : z ? '最低' : 'Min'}</span>
            </>
          )}
        </div>
        <div
          role="slider"
          tabIndex={0}
          className="jsh-plot"
          aria-label={label}
          aria-description={hint}
          aria-valuemin={first}
          aria-valuemax={last}
          aria-valuenow={point.step}
          aria-valuetext={describe}
          onFocus={(e) => {
            if (e.currentTarget.matches(':focus-visible') && !held) inspect({ curve, index, keyboard: true })
          }}
          onPointerMove={pointer}
          onPointerDown={pointer}
          onPointerLeave={() => {
            if (!held?.keyboard) inspect(undefined)
          }}
          onBlur={() => inspect(undefined)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              inspect(undefined)
              return
            }
            const next = {
              Home: 0,
              End: points.length - 1,
              ArrowLeft: index - 1,
              ArrowDown: index - 1,
              ArrowRight: index + 1,
              ArrowUp: index + 1,
            }[e.key]
            if (typeof next !== 'number') return
            e.preventDefault()
            e.stopPropagation()
            inspect({ curve, index: Math.max(0, Math.min(points.length - 1, next)), keyboard: true })
          }}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
            <path
              d={path}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.55"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <i className="jsh-guide" style={{ left: point.x + '%' }} />
          {points.map((p, i) => (
            <i
              key={p.step}
              className={p.y == null ? 'jsh-missing' : 'jsh-dot'}
              data-step={p.step}
              data-picked={i === index}
              style={{ left: p.x + '%', ...(p.y != null && { top: p.y + '%' }) }}
            />
          ))}
        </div>
        <div className="jsh-axis" title={hint}>
          <span title={String(first)}>{first}</span>
          <span title={String(last)}>{last}</span>
        </div>
      </div>
      <div className="jsh-current" title={describe} data-long={last >= 1e9}>
        <span>
          Step <b data-field="step">{point.step}</b>
        </span>
        <span>
          Loss <b data-field="loss">{shortMetric(point.loss, Math.max(6, digits ?? 7))}</b>
        </span>
        <span>
          {z ? '学习率' : 'LR'} <b data-field="lr">{shortMetric(point.lr)}</b>
        </span>
      </div>
    </div>
  )
}
