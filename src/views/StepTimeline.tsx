import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Play, AudioLines } from 'lucide-react'
import type { ReplayStep } from './stepReplay'
import { stamp } from '../model'
import './step-timeline.css'

export interface ReviewRequest {
  key: string
  step: number
  ts: number
  mode: 'single' | 'chain' | 'manual' | 'halt'
}
export interface StepSelection {
  chaining: boolean
  toggleChain: () => void
  key: string
  steps: ReplayStep[]
  current?: number
  play: (step: ReplayStep) => void
}

function text(row: ReplayStep, z: boolean) {
  return [
    'Step ' + row.step,
    'Loss ' + (row.loss ?? '—'),
    (z ? '前向层数 ' : 'Forward layers ') + (row.forward || '—'),
    (z ? '反向层数 ' : 'Backward layers ') + (row.backward || '—'),
    row.optimizer && (z ? '优化器更新' : 'Optimizer'),
    (z ? '采样 ' : 'Sample ') + stamp(row.ts),
  ]
    .filter(Boolean)
    .join(' · ')
}

export default function StepTimeline({ index, z }: { index: StepSelection; z: boolean }) {
  const { steps, current, play } = index
  const [hover, preview] = useState<number>()
  const target = steps.find((row) => row.step === current)
  const picked = steps.find((row) => row.step === hover) ?? target ?? steps.at(-1)!
  const losses = steps.flatMap((row) => (row.loss == null ? [] : [row.loss]))
  const lo = Math.min(...losses),
    hi = Math.max(...losses)
  const column = useRef<HTMLDivElement>(null)
  const count = steps.length
  useLayoutEffect(() => {
    const el = column.current?.querySelector<HTMLElement>('[aria-current="step"]')
    if (!el || !column.current) return
    const box = column.current.getBoundingClientRect(),
      cell = el.getBoundingClientRect()
    if (cell.left < box.left || cell.right > box.right)
      column.current.scrollLeft += cell.left - box.left - (box.width - cell.width) / 2
  }, [current, count])
  function nav(e: KeyboardEvent<HTMLButtonElement>) {
    const btn = e.currentTarget
    const next = {
      ArrowLeft: btn.previousElementSibling,
      ArrowRight: btn.nextElementSibling,
      Home: btn.parentElement?.firstElementChild,
      End: btn.parentElement?.lastElementChild,
    }[e.key]
    if (next instanceof HTMLButtonElement) {
      e.preventDefault()
      e.stopPropagation()
      next.focus()
    }
  }
  const help = z
    ? '每列来自同一次采样。数字是有记录的不同层数，空白代表缺少记录。点击播放该步的日志。'
    : 'Each column comes from one sample. Counts are distinct logged layers. Blanks mean no records. Click to replay.'
  return (
    <section className="step-timeline" aria-label={z ? '训练步记录' : 'Recorded steps'}>
      <div
        className="st-matrix"
        onPointerLeave={() => preview(undefined)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) preview(undefined)
        }}
      >
        <div className="st-labels" aria-hidden>
          <span>Step</span>
          <span>Loss</span>
          <span>{z ? '前向' : 'Forward'}</span>
          <span>{z ? '反向' : 'Backward'}</span>
          <span>{z ? '更新' : 'Update'}</span>
        </div>
        <div className="st-steps" ref={column}>
          <div className="st-columns">
            {steps.map((row, i) => {
              const has = row.events > 0
              const value = row.loss == null ? undefined : lo === hi ? 0.5 : (row.loss - lo) / (hi - lo)
              const description = text(row, z)
              const label = has ? (z ? '回放 ' : 'Replay ') : z ? '仅指标 ' : 'Metrics only '
              return (
                <button
                  key={row.step}
                  data-step={row.step}
                  data-events={row.events}
                  data-hover={row.step === hover}
                  aria-current={row === target ? 'step' : undefined}
                  tabIndex={row === target || (!target && i === count - 1) ? 0 : -1}
                  title={description}
                  aria-label={label + description}
                  aria-disabled={!has}
                  onClick={() => {
                    if (has) play(row)
                  }}
                  onPointerEnter={() => preview(row.step)}
                  onFocus={() => preview(row.step)}
                  onKeyDown={nav}
                >
                  <b>{row.step}</b>
                  <span className="st-metric">
                    {value != null && <i style={{ height: 10 + value * 84 + '%' }} />}
                  </span>
                  <span data-on={row.forward > 0}>{row.forward || ''}</span>
                  <span data-on={row.backward > 0}>{row.backward || ''}</span>
                  <span data-on={row.optimizer}>{row.optimizer ? '✓' : ''}</span>
                </button>
              )
            })}
          </div>
        </div>
        <div className="st-info">
          <header>
            <b>Step {picked.step}</b>
            <time>{stamp(picked.ts)}</time>
          </header>
          <div>
            Loss <b>{picked.loss == null ? '—' : Number(picked.loss.toPrecision(6))}</b>
          </div>
          <button title={text(picked, z)} disabled={!picked.events} onClick={() => play(picked)}>
            {picked.events > 0 ? (
              <>
                <Play size={12} fill="currentColor" />
                {z ? '播放' : 'Play'} · {picked.events} {z ? '条' : 'events'}
              </>
            ) : z ? (
              '仅有指标'
            ) : (
              'Metrics only'
            )}
          </button>
        </div>
      </div>
      <div className="st-note" title={help}>
        <AudioLines size={13} />
        {z
          ? '按步号排列 · 前向与反向显示有记录的层数 · 空白表示未记录'
          : 'Step order · Forward and backward show distinct logged layers. Blanks mean no record.'}
        <span>{z ? '点击列回放该步' : 'Select a column to replay'}</span>
      </div>
    </section>
  )
}
