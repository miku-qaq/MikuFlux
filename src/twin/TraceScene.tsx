import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Box, ChevronLeft, ChevronRight } from 'lucide-react'
import type { Lang } from '../types'
import type { Span } from '../views/traceParser'
import { useTheme } from '../theme'
import { studio } from './palette'
import { indexGroup, traceGroups, type TraceFrame } from './traceGroups'
import { traceStage } from './traceStage'
import './traceScene.css'

interface Props {
  latest?: boolean
  events: Span[]
  cursor: number
  lang: Lang
  inspect: (event: Span) => void
  reduced: boolean
}
const kinds = {
  zh: { compute: '计算', communication: '通信', phase: '阶段', other: '其他' },
  en: { compute: 'Compute', communication: 'Comm', phase: 'Phase', other: 'Other' },
}
const perPage = 4
const duration = (us: number) => (us >= 1000 ? (us / 1000).toFixed(2) + ' ms' : us.toFixed(1) + ' µs')
function display(f: TraceFrame, z: boolean) {
  const event = f.current
  if (!event)
    return f.progress === 0
      ? z
        ? '待开始'
        : 'Upcoming'
      : f.progress === 1
        ? z
          ? '已结束'
          : 'Finished'
        : z
          ? '无事件'
          : 'No event'
  const [compute, comm] = f.lanes
  if (event.op === 'MoE Dispatch' && event.expert && event.peer)
    return (
      'E' +
      event.expert +
      ' → R' +
      event.peer +
      (event.tokens != null ? ' · ' + event.tokens + ' tokens' : '')
    )
  if (event.microbatch) {
    const op = comm?.op === 'Send/Receive' ? comm.name.replace(/^Send\/Receive · /, '') : event.op
    return op + ' · ' + (z ? '微批 ' : 'MB ') + event.microbatch
  }
  if (compute || comm || (event.kind === 'other' && f.detail.length <= 28))
    return [f.phase, f.detail].filter(Boolean).join(' · ')
  return f.phase || f.detail || event.name
}

export function TraceScene({ latest, events, cursor, lang, inspect, reduced }: Props) {
  const theme = useTheme()
  const z = lang === 'zh'
  const { groups, kinds: types, heading } = useMemo(() => traceGroups(events, lang), [events, lang])
  const [page, move] = useState(0)
  const [hover, setHover] = useState(-1)
  const [failed, fail] = useState(false)
  const follow = groups[0]?.step && groups.length > perPage && cursor >= groups[perPage].start ? 1 : 0
  const current = Math.min(page, Math.max(0, Math.ceil(groups.length / perPage) - 1))
  const view = useMemo(
    () => groups.slice(current * perPage, (current + 1) * perPage).map(indexGroup),
    [groups, current],
  )
  const frames = useMemo(() => view.map((read) => read(cursor)), [view, cursor])
  const host = useRef<HTMLDivElement>(null)
  const stage = useRef<ReturnType<typeof traceStage> | null>(null)
  const hasData = groups.length > 0
  useLayoutEffect(() => {
    if (!host.current) return
    try {
      stage.current = traceStage(host.current)
      fail(false)
    } catch (e) {
      console.error('Trace WebGL unavailable', e)
      fail(true)
    }
    return () => {
      stage.current?.dispose()
      stage.current = null
    }
  }, [hasData])
  useLayoutEffect(() => {
    try {
      stage.current?.sync(frames, theme, hover, reduced)
    } catch (e) {
      stage.current?.dispose()
      stage.current = null
      console.error('Trace render failed', e)
      fail(true)
    }
  }, [frames, theme, hover, reduced])
  useLayoutEffect(() => {
    move(follow)
    setHover(-1)
  }, [events, follow])
  if (!groups.length) return null
  const help = z
    ? '芯片是逻辑分组，颜色表示当前事件。前沿条带按组内时间从左向右展开。点击查看当前或组内首个事件。'
    : 'Logical groups. Color shows active events. Front tracks use local time, left to right. Click to inspect the current or first event.'
  return (
    <section className="mf-trace-scene" data-surface={theme} style={{ background: studio[theme].backdrop }}>
      <div className="mf-trace-title">
        <Box size={16} />
        <strong>
          {latest
            ? z
              ? '最近完成的事件'
              : 'Last completed event'
            : z
              ? '三维事件回放'
              : '3D event playback'}
        </strong>
        <span title={heading}>{heading}</span>
        {groups.length > perPage && (
          <div className="mf-trace-pages">
            <button
              disabled={current === 0}
              onClick={() => move(current - 1)}
              aria-label={z ? '上一组' : 'Previous groups'}
            >
              <ChevronLeft size={14} />
            </button>
            {current + 1} / {Math.ceil(groups.length / perPage)}
            <button
              disabled={(current + 1) * perPage >= groups.length}
              onClick={() => move(current + 1)}
              aria-label={z ? '下一组' : 'Next groups'}
            >
              <ChevronRight size={14} />
            </button>
          </div>
        )}
      </div>
      <div className="mf-trace-packages" style={{ maxWidth: frames.length * 500 }}>
        <div className="mf-trace-canvas" aria-hidden ref={host} />
        {failed && (
          <div role="status">
            {z ? '三维画面不可用，仍可检查事件' : '3D unavailable. Events can still be inspected.'}
          </div>
        )}
        {frames.map((f, i) => {
          const g = f.group
          const event = f.current ?? g.events[0]
          const kind = f.lanes[0]
            ? 'compute'
            : f.lanes[1]
              ? 'communication'
              : f.lanes[2]
                ? 'phase'
                : f.lanes[3]
                  ? 'other'
                  : 'idle'
          const caption = display(f, z)
          const subtitle = g.step ? duration(g.end - g.start) : g.sub
          return (
            <button
              key={i}
              type="button"
              className="mf-trace-slot"
              data-kind={kind}
              title={
                g.title +
                ' · ' +
                g.sub +
                '\n' +
                (f.current ? '' : z ? '首个事件 · ' : 'First event · ') +
                event.name +
                ' · ' +
                duration(event.end - event.start)
              }
              onClick={() => inspect(event)}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(-1)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(-1)}
            >
              <b>
                {g.title}
                {subtitle && <small> {subtitle}</small>}
              </b>
              <span>{caption}</span>
            </button>
          )
        })}
      </div>
      <div className="mf-trace-key" title={help}>
        {types.map((kind) => (
          <span key={kind} data-kind={kind}>
            <i />
            {kinds[lang][kind]}
          </span>
        ))}
        <small>
          {z
            ? '颜色表示当前事件 · 前沿条带为组内时间 · 点击检查'
            : 'Active event colors · Local time tracks · Click to inspect'}
        </small>
      </div>
    </section>
  )
}
export default TraceScene
