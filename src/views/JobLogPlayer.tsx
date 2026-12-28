import { useEffect, useLayoutEffect, useMemo, useState, type PointerEvent } from 'react'
import { ArrowRight, ChevronLeft, ChevronRight, ListOrdered, Pause, Play, SkipForward } from 'lucide-react'
import { Select } from '../ui'
import type { Job } from './jobs.ts'
import { entryBadge, entryTitle, logBatch, logEntries, phaseTitle } from './jobLog.ts'
import { advanceLog, startStep, stepRanges, type LogCursor } from './logPlayback.ts'
import './job-log.css'

const speeds = [0.5, 1, 2, 4].map((n) => [n, n + '×'] as const)

// An inspection is local to the log. GPU/SM readings continue to belong to
// the selected hardware sample. Replace the cursor when that batch changes.
export function useLogPlayer(job?: Job) {
  const data = useMemo(() => {
    if (!job) return
    const o = job.observation
    const entries = logEntries(o)
    if (!entries) return
    const batch = logBatch(job.key, o, entries)
    return { entries, batch, rank: o.rank, steps: stepRanges(entries) }
  }, [job?.key, job?.observation])
  const [cursor, set] = useState<LogCursor>()
  const [speed, setSpeed] = useState(1)
  const batch = data?.batch
  const last = (data?.entries.length ?? 0) - 1
  const selected = cursor && cursor.batch === batch ? cursor : undefined
  const i = selected?.i ?? last
  const playing = !!selected?.playing
  useLayoutEffect(() => {
    set(undefined)
  }, [batch])
  useEffect(() => {
    if (!selected?.playing) return
    const timer = window.setTimeout(() => {
      set((c) => (c === selected ? advanceLog(selected, last) : c))
    }, 950 / speed)
    const hide = () => {
      if (document.hidden) set((c) => (c?.playing ? { ...c, playing: false } : c))
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [selected, last, speed])
  if (!data) return
  function move(next: number, play = false) {
    if (!batch) return
    const position = Math.min(last, Math.max(0, next))
    set(position === last ? undefined : { batch, i: position, playing: play })
  }
  const current = data.entries[i]
  const inStep = selected?.through != null
  const playingStep = playing && inStep ? current.step : undefined
  const toggle = () => {
    if (selected && i < last) set({ ...selected, playing: !playing })
    else move(0, true)
  }
  const playStep = (step = current.step) => {
    const range = data.steps.find((s) => s.step === step)
    if (range) set(startStep(data.batch, range))
  }
  return { ...data, i, last, current, playing, inStep, playingStep, speed, setSpeed, move, toggle, playStep }
}

type Player = NonNullable<ReturnType<typeof useLogPlayer>>

export default function JobLogPlayer({
  log,
  z,
  onPlayStep,
  onInteract,
}: {
  log: Player
  z: boolean
  onPlayStep?: (step: number) => void
  onInteract?: (scrub: boolean) => void
}) {
  const { current, entries, i, last, rank, playing, move, toggle, steps, speed, inStep } = log
  const { phase, activeLayer, route } = current
  const range = steps.find((s) => s.step === current.step)!
  const one = range.first === range.last
  const stepAction = inStep
    ? playing
      ? z
        ? '暂停本步'
        : 'Pause step'
      : z
        ? '继续本步'
        : 'Resume step'
    : z
      ? '播放本步'
      : 'Play step'
  const stepTip = one
    ? z
      ? '本步仅有一条日志'
      : 'Only one entry for this step'
    : z
      ? '仅回放本步已记录的事件，首尾可能不完整。'
      : 'Play only recorded events for this step. Its beginning or end may be missing.'
  function scrub(e: PointerEvent<HTMLDivElement>) {
    const elements = Array.from(e.currentTarget.children)
    const position = elements.findIndex((cell) => e.clientX < cell.getBoundingClientRect().right)
    move(position < 0 ? last : position)
  }
  const tip = z
    ? '日志按写入顺序等间隔播放，更新批次时返回末条。拖动或按左右键查看，按 Esc 返回末条。硬件读数仍取自所选采样。'
    : 'Play entries at equal intervals. Drag or use arrow keys to step. Esc and new batches return to the last entry. Hardware readings remain tied to their sample.'
  const title = entryTitle(current, rank, z)
  const play = playing
    ? z
      ? '暂停日志回放'
      : 'Pause log replay'
    : z
      ? '按顺序播放日志'
      : 'Play log in order'
  return (
    <section
      className="jlp"
      data-phase={phase ?? 'route'}
      aria-label={z ? '训练日志回放' : 'Training log replay'}
      onPointerDownCapture={(e) =>
        onInteract?.(!(e.target as Element).closest('.jlp-play-step,.jlp-speed,.jlp-play'))
      }
      onKeyDownCapture={(e) => {
        if (e.key !== 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey)
          onInteract?.(!(e.target as Element).closest('.jlp-play-step,.jlp-speed,.jlp-play'))
      }}
    >
      <header>
        <span className="jlp-label" title={tip}>
          <ListOrdered size={14} />
          {z ? '日志顺序' : 'Log order'}
        </span>
        {steps.length > 1 ? (
          <Select
            cls="jlp-step"
            label={z ? '选择有日志的训练步' : 'Select a recorded step'}
            value={current.step}
            items={steps.map(({ step }) => [step, 'Step ' + step] as const)}
            onChange={(v) => {
              const target = steps.find((s) => s.step === Number(v))
              if (target) move(target.first)
            }}
          />
        ) : (
          <strong>Step {current.step}</strong>
        )}
        <span className="jlp-entry" title={title}>
          {route ? (
            <>
              <b>R{rank}</b>
              <ArrowRight size={12} />
              <b>R{route.peer}</b>
              <span>
                {z ? '专家' : 'Expert'} #{route.expert}
              </span>
              <span>
                {route.tokens} {route.tokens === 1 ? 'token' : 'tokens'}
              </span>
            </>
          ) : (
            <>
              <b>{phaseTitle(phase, z)}</b>
              {activeLayer != null && (
                <span>{z ? '第 ' + (activeLayer + 1) + ' 层' : 'Layer ' + (activeLayer + 1)}</span>
              )}
            </>
          )}
        </span>
        <small title={tip}>{z ? '等间隔回放 · 无耗时数据' : 'Equal spacing · no timing'}</small>
        <button
          type="button"
          className="jlp-play-step"
          disabled={one}
          title={stepTip}
          aria-pressed={log.playingStep != null}
          onClick={() => (inStep ? toggle() : (onPlayStep ?? log.playStep)(current.step))}
        >
          {log.playingStep != null ? (
            <Pause size={11} fill="currentColor" />
          ) : (
            <Play size={11} fill="currentColor" />
          )}
          {stepAction}
        </button>
        <Select
          cls="jlp-speed"
          label={z ? '日志回放速度' : 'Log playback speed'}
          value={speed}
          items={speeds}
          onChange={(v) => log.setSpeed(+v)}
        />
      </header>
      <div className="jlp-body">
        <div className="jlp-controls">
          <button
            type="button"
            disabled={!i}
            onClick={() => move(i - 1)}
            aria-label={z ? '上一条日志' : 'Previous log entry'}
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            className="jlp-play"
            disabled={!last}
            onClick={toggle}
            aria-label={play}
            title={play}
            aria-pressed={playing}
          >
            {playing ? <Pause size={13} fill="currentColor" /> : <Play size={13} fill="currentColor" />}
          </button>
          <button
            type="button"
            disabled={i === last}
            onClick={() => move(i + 1)}
            aria-label={z ? '下一条日志' : 'Next log entry'}
          >
            <ChevronRight size={14} />
          </button>
        </div>
        <div
          className="jlp-strip"
          role="slider"
          tabIndex={0}
          aria-label={z ? '按日志顺序定位' : 'Inspect in log order'}
          aria-description={tip}
          aria-valuemin={1}
          aria-valuemax={last + 1}
          aria-valuenow={i + 1}
          aria-valuetext={title}
          onPointerDown={(e) => {
            if (e.button || !e.isPrimary) return
            e.currentTarget.setPointerCapture(e.pointerId)
            scrub(e)
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) scrub(e)
          }}
          onKeyDown={(e) => {
            const next = {
              ArrowLeft: i - 1,
              ArrowRight: i + 1,
              ArrowUp: i + 1,
              ArrowDown: i - 1,
              Home: 0,
              End: last,
              Escape: last,
            }[e.key]
            if (typeof next !== 'number' && e.key !== ' ') return
            e.preventDefault()
            e.stopPropagation()
            if (e.key === ' ') toggle()
            else move(next!)
          }}
        >
          {entries.map((entry, n) => (
            <span
              key={n}
              data-phase={entry.phase ?? 'route'}
              data-active={i === n}
              aria-hidden
              data-step={entry.step}
              data-selected-step={current.step === entry.step}
              data-new={n > 0 && entries[n - 1].step !== entry.step}
              title={entryTitle(entry, rank, z)}
            >
              <i data-caption={entryBadge(entry, z)} />
            </span>
          ))}
        </div>
        <output>
          {i + 1} / {last + 1}
        </output>
        <button
          type="button"
          className="jlp-end"
          disabled={i === last}
          onClick={() => move(last)}
          aria-label={z ? '返回末条' : 'Last entry'}
          title={z ? '返回末条' : 'Last entry'}
        >
          <SkipForward size={13} />
        </button>
      </div>
    </section>
  )
}
