import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import { ArrowUpRight, Layers2, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import type { Lang } from '../types'
import { deviceLabel } from '../model.ts'
import { useTheme } from '../theme'
import { Empty } from './shared'
import { overlap } from './traceParser'
import type { EventKind, Span } from './traceParser'
import { trainingSteps, stepIndex } from './traceSteps'
import { traceClock, equalStepClock } from './traceClock'
import LossTrend from './LossTrend'
import ParallelSchedule from './ParallelSchedule'
import RouteMap from './RouteMap'
import ModelFlow from './ModelFlow.tsx'
import HostSample from './HostSample'
import type { Timing } from './liveTrace'
import StepProgress from './StepProgress'
import CorrelatedScene from './CorrelatedScene'
import './trace-playback.css'

interface PlaybackProps {
  timing?: Timing
  single: boolean
  focusStep: (s: Span) => void
  origin: number
  visible: boolean
  reduced: boolean
  autoplay: boolean
  bookmark: { current: number | undefined }
  events: Span[]
  range: [number, number]
  selection?: Span
  colors: Record<EventKind, string>
  formatTime: (us: number) => string
  lang: Lang
  inspect: (span: Span) => void
}

const order: EventKind[] = ['phase', 'compute', 'communication', 'other']
const labels = {
  zh: { phase: '阶段', compute: '计算', communication: '通信', other: '其他' },
  en: { phase: 'Phase', compute: 'Compute', communication: 'Communication', other: 'Other' },
}
const row = 33
const block = 256
const cardLimit = 24

// Spans are sorted by start. Keep long, nested CPU ranges searchable without
// scanning every intervening kernel on each frame or every backward seek.
function indexSpans(events: Span[]) {
  const lastEnd: number[] = []
  const kinds = new Set<EventKind>()
  events.forEach((span, i) => {
    const b = Math.floor(i / block)
    lastEnd[b] = Math.max(lastEnd[b] ?? 0, span.end)
    kinds.add(span.kind)
  })
  return {
    lanes: order.filter((kind) => kinds.has(kind)),
    hasKernels: events.some((e) => e.kernel),
    at(time: number) {
      const active: Span[] = []
      for (let b = 0; b < lastEnd.length && events[b * block].start <= time; b++) {
        if (lastEnd[b] <= time) continue
        const limit = Math.min((b + 1) * block, events.length)
        for (let i = b * block; i < limit && events[i].start <= time; i++) {
          if (events[i].end > time) active.push(events[i])
        }
      }
      return active
    },
  }
}

// Merge concurrent intervals of the same kind for the overview only. The
// event list and overlap calculation below retain every original span.
function Bands({
  events,
  range,
  lanes,
  colors,
}: Pick<PlaybackProps, 'events' | 'range' | 'colors'> & { lanes: EventKind[] }) {
  const [start, end] = range
  const theme = useTheme()
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const node = ref.current!
    const ctx = node.getContext('2d')
    if (!ctx) return
    function draw() {
      if (!ctx) return
      const width = node.clientWidth
      const scale = Math.min(window.devicePixelRatio || 1, 2)
      node.width = Math.round(width * scale)
      node.height = lanes.length * row * scale
      ctx.scale(scale, scale)
      ctx.font = '11px Menlo, monospace'
      ctx.textBaseline = 'middle'
      const project = (us: number) => ((us - start) * width) / (end - start)
      lanes.forEach((kind, i) => {
        const y = i * row
        let first: Span | undefined
        let mixed = false
        let until = -Infinity
        function paint() {
          if (!first || !ctx) return
          const x = Math.max(0, project(first.start))
          const w = Math.min(width, project(until)) - x
          ctx.fillStyle = colors[kind]
          ctx.fillRect(x, y + 6, Math.max(0.8, w - (w > 4 ? 1 : 0)), row - 12)
          // Do not label a union of distinct, overlapping events as one op.
          if (mixed || kind === 'other' || w < first.op.length * 7 + 14) return
          ctx.fillStyle = theme === 'light' ? '#fff' : '#0b1015'
          ctx.fillText(first.op, x + 7, y + row / 2)
        }
        for (const event of events) {
          if (event.kind !== kind) continue
          if (event.start >= until) {
            paint()
            first = event
            mixed = false
          } else if (event.op !== first?.op) mixed = true
          until = Math.max(until, event.end)
        }
        paint()
      })
    }
    const resize = new ResizeObserver(draw)
    resize.observe(node)
    return () => resize.disconnect()
  }, [start, end, events, lanes, colors, theme])
  return <canvas ref={ref} style={{ height: row * lanes.length }} />
}

export default function TracePlayback({
  timing,
  origin,
  events,
  range,
  selection,
  colors,
  formatTime,
  lang,
  inspect,
  visible,
  reduced,
  autoplay,
  single,
  focusStep,
  bookmark,
}: PlaybackProps) {
  const [start, end] = range
  const z = lang === 'zh'
  const [cursor, setCursor] = useState(Math.max(start, bookmark.current ?? selection?.start ?? start))
  const [seconds, setSeconds] = useState(single ? 5 : 20)
  const [mode, setMode] = useState<'raw' | 'gaps' | 'steps'>('raw')
  const steps = useMemo(() => trainingSteps(events), [events])
  const gaps = useMemo(() => traceClock(events, start, end), [events, start, end])
  const equal = useMemo(() => equalStepClock(events, steps, start, end), [events, steps, start, end])
  const hasGap = gaps.total > 0 && gaps.total < (end - start) * 0.999999
  const clock = mode === 'gaps' && hasGap ? gaps : mode === 'steps' && seconds ? equal : undefined
  const [running, setRunning] = useState<{ from: number; at: number } | null>(() =>
    autoplay && visible ? { from: start, at: performance.now() } : null,
  )
  useEffect(() => {
    bookmark.current = cursor
  }, [bookmark, cursor])
  useEffect(() => {
    if (!visible) setRunning(null)
  }, [visible])
  const index = useMemo(() => indexSpans(events), [events])
  const active = useMemo(() => index.at(cursor), [index, cursor])
  const step = steps[stepIndex(steps, cursor)]
  const marker = step?.marker
  const simultaneous = overlap(active).shared > 0
  const position = ((cursor - start) * 100) / (end - start)
  useEffect(() => {
    if (!running) return
    const rate = seconds ? (clock?.total ?? end - start) / (seconds * 1000) : 1000 // µs per wall-clock ms
    const from = clock ? clock.offset(running.from) : running.from
    let frame: number
    function tick(now: number) {
      if (!running) return
      const elapsed = from + Math.max(0, now - running.at) * rate
      const next = clock ? clock.time(elapsed) : elapsed
      setCursor(Math.min(end, next))
      if (next < end) frame = requestAnimationFrame(tick)
      else setRunning(null)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [running, start, end, seconds, clock])

  function seek(value: number) {
    setRunning(null)
    setCursor(Math.max(start, Math.min(end, value)))
  }
  function jump(forward: boolean) {
    let lo = 0,
      hi = events.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (forward ? events[mid].start <= cursor : events[mid].start < cursor) lo = mid + 1
      else hi = mid
    }
    seek(forward ? (events[lo]?.start ?? end) : (events[lo - 1]?.start ?? start))
  }
  function scrub(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    seek(start + ((e.clientX - rect.left) / rect.width) * (end - start))
  }
  if (!events.length)
    return (
      <div className="vx-blank">
        <Empty text={z ? '当前范围内没有事件' : 'No events in this window'} />
      </div>
    )
  return (
    <div className="tp-root">
      <div className="vx-tools tp-controls">
        <button
          type="button"
          className="vx-btn vx-icon"
          disabled={cursor <= start}
          aria-label={z ? '上一个事件起点' : 'Previous event start'}
          onClick={() => jump(false)}
        >
          <SkipBack size={14} />
        </button>
        <button
          type="button"
          className="vx-btn tp-play"
          onClick={() => {
            if (running) setRunning(null)
            else {
              const from = cursor >= end ? start : cursor
              setCursor(from)
              setRunning({ from, at: performance.now() })
            }
          }}
        >
          {running ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
          {running ? (z ? '暂停' : 'Pause') : z ? '播放' : 'Play'}
        </button>
        <button
          type="button"
          className="vx-btn vx-icon"
          disabled={cursor >= end}
          aria-label={z ? '下一个事件起点' : 'Next event start'}
          onClick={() => jump(true)}
        >
          <SkipForward size={14} />
        </button>
        <output>{formatTime(cursor)}</output>
        <select
          value={seconds}
          aria-label={z ? '回放速度' : 'Playback speed'}
          onChange={(e) => {
            if (running) setRunning({ from: cursor, at: performance.now() })
            if (!+e.target.value && mode === 'steps') setMode('raw')
            setSeconds(+e.target.value)
          }}
        >
          {[5, 10, 20, 60, 0].map((s) => (
            <option key={s} value={s}>
              {s ? s + (z ? ' 秒 / 窗口' : ' s / window') : z ? '原速' : 'Real time'}
            </option>
          ))}
        </select>
        {hasGap && (
          <button
            className="vx-btn tp-skip"
            aria-pressed={mode === 'gaps'}
            title={
              z
                ? '播放时仅跳过所选范围内没有事件覆盖的时间，保留原始时间轴。'
                : 'Skip uncovered intervals during playback. Original timestamps are preserved.'
            }
            onClick={() => {
              if (running) setRunning({ from: cursor, at: performance.now() })
              setMode(mode === 'gaps' ? 'raw' : 'gaps')
            }}
          >
            {z ? '跳过空白' : 'Skip gaps'}
          </button>
        )}
        {equal && (
          <button
            type="button"
            className="vx-btn tp-equal"
            aria-pressed={mode === 'steps'}
            title={
              z
                ? '各步占用相同播放时间，步内按原始耗时比例推进，略过步间空白。'
                : 'Give each step equal screen time, retain phase proportions and skip gaps between steps.'
            }
            onClick={() => {
              if (running) setRunning({ from: cursor, at: performance.now() })
              if (!seconds) setSeconds(20)
              setMode(mode === 'steps' ? 'raw' : 'steps')
            }}
          >
            {z ? '按步均分' : 'Equal steps'}
          </button>
        )}
        {marker &&
          marker.start >= start &&
          marker.end <= end &&
          (marker.start > start || marker.end < end) && (
            <button type="button" className="vx-btn tp-single" onClick={() => focusStep(marker)}>
              <Play size={13} />
              {z ? '回放单步' : 'Replay step'} {step.number}
            </button>
          )}
        <LossTrend events={events} lang={lang} cursor={cursor} seek={seek} />
        <span>
          {mode === 'steps'
            ? z
              ? '步内按原始耗时比例播放'
              : 'Original proportions within each step'
            : z
              ? '拖动时间线定位 · 方向键逐事件跳转'
              : 'Drag to seek · Arrow keys step through events'}
        </span>
      </div>
      {visible && (
        <CorrelatedScene
          timing={timing}
          origin={origin}
          spans={active}
          animate={!!running}
          events={events}
          cursor={cursor}
          lang={lang}
          inspect={inspect}
          reduced={reduced}
        />
      )}
      <StepProgress steps={steps} cursor={cursor} lang={lang} format={formatTime} seek={seek} />
      <ParallelSchedule {...{ events, range, cursor, lang, seek, inspect }} />
      <RouteMap events={events} cursor={cursor} lang={lang} seek={seek} />
      <ModelFlow events={events} cursor={cursor} lang={lang} seek={seek} inspect={inspect} />
      {timing && (
        <HostSample source={timing} us={origin + cursor} lang={lang} devices={active.map((e) => e.device)} />
      )}
      <div className="tp-map">
        <div className="tp-lanes">
          {index.lanes.map((kind) => (
            <div style={{ height: row }} key={kind}>
              <i style={{ background: colors[kind] }} />
              {labels[lang][kind]}
            </div>
          ))}
        </div>
        <div
          className="tp-graph"
          role="slider"
          tabIndex={0}
          aria-label={z ? '追踪时间' : 'Trace time'}
          aria-valuemin={start}
          aria-valuemax={end}
          aria-valuenow={cursor}
          aria-valuetext={formatTime(cursor)}
          onPointerDown={(e) => {
            if (e.button !== 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            scrub(e)
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) scrub(e)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') jump(false)
            else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') jump(true)
            else if (e.key === 'Home') seek(start)
            else if (e.key === 'End') seek(end)
            else return
            e.preventDefault()
          }}
        >
          <div className="tp-ticks">
            {[0, 1, 2, 3, 4].map((step) => (
              <span key={step} style={{ left: step * 25 + '%' }}>
                {formatTime(start + ((end - start) * step) / 4)}
              </span>
            ))}
          </div>
          <div className="tp-strip">
            <Bands events={events} range={range} lanes={index.lanes} colors={colors} />
            <div className="tp-cursor" style={{ left: position + '%' }} />
          </div>
        </div>
      </div>
      <div className="tp-summary">
        <strong>
          {z ? '此刻事件' : 'Active events'} · {active.length}
        </strong>
        <span data-overlap={simultaneous}>
          <Layers2 size={14} />
          {!index.hasKernels
            ? z
              ? '当前范围无设备 kernel 记录'
              : 'No device kernels in this window'
            : simultaneous
              ? z
                ? '计算与通信 kernel 正在重叠'
                : 'Compute and communication kernels overlap'
              : z
                ? '此刻未确认 kernel 重叠'
                : 'No confirmed kernel overlap now'}
        </span>
      </div>
      <div className="tp-events">
        {index.lanes.map((kind) => {
          const matches = active.filter((event) => event.kind === kind).reverse()
          return (
            <section key={kind} style={{ color: colors[kind] }} data-idle={!matches.length}>
              <div className="tp-kind">
                {labels[lang][kind]} <span>{matches.length}</span>
              </div>
              {matches.length === 0 && <div className="tp-quiet">{z ? '此刻无记录' : 'No event now'}</div>}
              {matches.slice(0, cardLimit).map((event, i) => {
                const elapsed = cursor - event.start
                const duration = event.end - event.start
                return (
                  <button
                    key={i}
                    type="button"
                    className="tp-event"
                    title={event.name}
                    onClick={() => inspect(event)}
                  >
                    <strong>{event.name}</strong>
                    <ArrowUpRight size={14} />
                    <small>
                      {[
                        event.category,
                        event.rank && 'Rank ' + event.rank,
                        event.device && 'Device ' + deviceLabel(event.device),
                        event.stream && 'Stream ' + event.stream,
                        event.pid && 'PID ' + event.pid,
                      ]
                        .filter(Boolean)
                        .join(' · ') || '—'}
                    </small>
                    <i>
                      <b style={{ width: (100 * elapsed) / duration + '%' }} />
                    </i>
                    <span>
                      {formatTime(elapsed)} / {formatTime(duration)}
                    </span>
                  </button>
                )
              })}
              {matches.length > cardLimit && (
                <p className="vx-note">
                  {z
                    ? '仅显示最近开始的 ' + cardLimit + ' 个事件，完整列表见事件分析。'
                    : 'Showing the latest ' + cardLimit + ' starts. See Events for the full list.'}
                </p>
              )}
            </section>
          )
        })}
      </div>
      <p className="vx-note">
        {z
          ? '按文件时间戳回放所选范围。色带合并同类事件，卡片显示已过时间与原始时长。点击事件查看详情。'
          : 'Replays the selected timestamps. Bands combine events by kind. Cards show elapsed and original duration. Click for event details.'}
      </p>
    </div>
  )
}
