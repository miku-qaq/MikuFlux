import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Blocks, ChevronDown, ChevronLeft, ChevronRight, Network, Split } from 'lucide-react'
import { deviceLabel } from '../model'
import type { Lang } from '../types'
import {
  analyzeFlow,
  dispatchTokens,
  indexFlow,
  moduleKey,
  modelScopes,
  nextAnnotation,
  type Scope,
} from './flowAnalysis.ts'
import type { Span } from './traceParser'
import './model-flow.css'

interface Props {
  events: Span[]
  cursor: number
  lang: Lang
  seek: (us: number) => void
  inspect: (event: Span) => void
}
type Flow = ReturnType<typeof analyzeFlow>
type Seek = Props['seek']
const stamp = (us: number) =>
  us >= 1e6
    ? +(us / 1e6).toFixed(5) + ' s'
    : us >= 1000
      ? +(us / 1000).toFixed(3) + ' ms'
      : +us.toFixed(3) + ' µs'
const join = (parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ')
const source = (e: Span) => join([e.rank && 'Rank ' + e.rank, e.pid && 'PID ' + e.pid, e.run])
const moduleName = (e: Span, z: boolean) => join([e.layer && (z ? '层 ' : 'L') + e.layer, e.module])
const identity = (e: Span, z: boolean) =>
  join([
    e.device && (z ? '设备 ' : 'Device ') + deviceLabel(e.device),
    e.step && (z ? '步 ' : 'Step ') + e.step,
    e.microbatch && (z ? '微批 ' : 'MB ') + e.microbatch,
  ])
const groupName = (e: Span) => join([e.parallel, e.group])
const route = (e: Span) =>
  e.op === 'MoE Dispatch' && e.rank && e.peer ? 'Rank ' + e.rank + ' → ' + e.peer : ''
const inSpan = (e: Span, cursor: number) => e.start <= cursor && cursor < e.end

function Modules({
  flow,
  cursor,
  active,
  seek,
  z,
}: {
  flow: Flow
  cursor: number
  active: Span[]
  seek: Seek
  z: boolean
}) {
  const rail = useRef<HTMLDivElement>(null)
  const matches = new Map(active.map((e) => [moduleKey(e), e]))
  const positions = useMemo(() => new Map(flow.modules.map((m, i) => [m.key, i])), [flow])
  const current = active.findLast((e) => positions.has(moduleKey(e)))
  const key = current && moduleKey(current)
  const index = key ? (positions.get(key) ?? -1) : -1
  const first = Math.max(0, Math.min(index - 20, flow.modules.length - 64))
  useEffect(() => {
    const row = rail.current
    const cell = row?.querySelector<HTMLElement>('[aria-current]')
    if (!row || !cell) return
    if (
      cell.offsetLeft < row.scrollLeft ||
      cell.offsetLeft + cell.offsetWidth > row.scrollLeft + row.clientWidth
    )
      row.scrollLeft = Math.max(0, cell.offsetLeft - row.clientWidth / 3)
  }, [key])
  return (
    <div
      className="mf-modules"
      ref={rail}
      aria-label={z ? '模块，按首次标注顺序' : 'Modules in order of first annotation'}
    >
      {first > 0 && <small>+{first}</small>}
      {flow.modules.slice(first, first + 64).map((m) => {
        const e = m.events[0]
        const now = matches.get(m.key)
        return (
          <button
            key={m.key}
            type="button"
            aria-current={m.key === key ? 'step' : undefined}
            data-active={!!now}
            title={moduleName(e, z) + ' · ' + (z ? '跳至下一次标注' : 'Jump to next occurrence')}
            onClick={() => seek(nextAnnotation(m.events, cursor).start)}
          >
            {e.layer && (
              <small>
                {z ? '层 ' : 'L'}
                {e.layer}
              </small>
            )}
            {e.module && <span>{e.module}</span>}
            {now && <i style={{ width: (100 * (cursor - now.start)) / (now.end - now.start) + '%' }} />}
          </button>
        )
      })}
      {first + 64 < flow.modules.length && <small>+{flow.modules.length - first - 64}</small>}
    </div>
  )
}

interface PlotProps {
  flow: Flow
  cursor: number
  z: boolean
  seek: Seek
}
function Communication({ flow, cursor, z, seek }: PlotProps) {
  const { lanes, begin, end } = useMemo(() => {
    const begin = flow.events[0].start
    const end = flow.events.reduce((max, e) => Math.max(e.end, max), begin)
    const x = (t: number) => (((t - begin) * 500) / (end - begin)).toFixed(3)
    const lanes = flow.groups.map((lane) => ({
      ...lane,
      path: lane.intervals.map(([a, b]) => 'M' + x(a) + ' 6H' + x(b)).join(' '),
    }))
    return { lanes, begin, end }
  }, [flow])
  return (
    <section className="mf-chart">
      <div className="mf-caption">
        <Network size={14} />
        <strong
          title={
            z
              ? '同一来源、设备和通信组内的重叠区间只计一次'
              : 'Overlapping intervals count once per source, device and group'
          }
        >
          {z ? '通信组时长' : 'Group duration'}
        </strong>
        <time>
          {stamp(begin)} – {stamp(end)}
        </time>
      </div>
      <div className="mf-bars">
        {lanes.map((lane) => {
          const first = lane.events[0]
          const label = join([
            groupName(first),
            first.device && (z ? '设备 ' : 'Device ') + deviceLabel(first.device),
          ])
          return (
            <button
              type="button"
              key={lane.key}
              title={label + ' · ' + lane.events.length + (z ? ' 个事件' : ' events')}
              onClick={() => seek(nextAnnotation(lane.events, cursor).start)}
            >
              <span>{label}</span>
              <svg viewBox="0 0 500 12" preserveAspectRatio="none" aria-hidden>
                <path
                  d={lane.path}
                  stroke="var(--purple)"
                  strokeWidth={7}
                  strokeLinecap="butt"
                  vectorEffect="non-scaling-stroke"
                />
                {cursor >= begin && cursor <= end && (
                  <path
                    d={'M' + (500 * (cursor - begin)) / (end - begin) + ' 0v12'}
                    stroke="var(--text)"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </svg>
              <time>{stamp(lane.duration)}</time>
            </button>
          )
        })}
      </div>
    </section>
  )
}

function Experts({ flow, cursor, z, seek }: PlotProps) {
  const peak = flow.experts[0].tokens
  const query = useMemo(() => indexFlow(flow.events), [flow])
  const activeIds = new Set(
    query(cursor)
      .filter((e) => dispatchTokens(e) != null)
      .map((e) => e.expert),
  )
  return (
    <section className="mf-chart">
      <div className="mf-caption">
        <Split size={14} />
        <strong>{z ? '专家分发' : 'Expert dispatch'}</strong>
        <span>{flow.total.toLocaleString()} tokens</span>
        {flow.peakRatio != null && (
          <b
            title={
              z
                ? '所选来源中，已上报专家的最大分发量除以平均分发量'
                : 'Highest token count divided by the mean among reported experts in this source'
            }
          >
            {z ? '峰值 / 均值' : 'Peak / mean'} {flow.peakRatio.toFixed(2)}×
          </b>
        )}
      </div>
      <div className="mf-bars">
        {flow.experts.map((expert) => {
          const active = activeIds.has(expert.id)
          return (
            <button
              type="button"
              key={expert.id}
              data-active={active}
              title={
                (z ? '专家 ' : 'Expert ') +
                expert.id +
                ' · ' +
                expert.events.length +
                (z ? ' 条有效路由' : ' counted routes')
              }
              onClick={() => seek(nextAnnotation(expert.events, cursor).start)}
            >
              <span>
                {z ? '专家 ' : 'Expert '}
                {expert.id}
              </span>
              <i>
                <b style={{ width: (peak ? (100 * expert.tokens) / peak : 0) + '%' }} />
              </i>
              <time>{expert.tokens.toLocaleString()}</time>
            </button>
          )
        })}
      </div>
    </section>
  )
}

function Records({
  flow,
  cursor,
  z,
  seek,
  inspect,
}: {
  flow: Flow
  cursor: number
  z: boolean
  seek: Seek
  inspect: Props['inspect']
}) {
  const [page, setPage] = useState(0)
  const [routes, setRoutes] = useState(!!flow.routes.length)
  const events = routes && flow.routes.length ? flow.routes : flow.events
  const size = 16
  const pages = Math.ceil(events.length / size)
  const current = Math.min(pages - 1, page)
  return (
    <div className="mf-records">
      <div className="mf-caption">
        {flow.routes.length > 0 ? (
          <div className="vx-segment">
            <button
              type="button"
              aria-pressed={!routes}
              onClick={() => {
                setRoutes(false)
                setPage(0)
              }}
            >
              {z ? '标注事件' : 'Annotations'} · {flow.events.length}
            </button>
            <button
              type="button"
              aria-pressed={routes}
              onClick={() => {
                setRoutes(true)
                setPage(0)
              }}
            >
              {z ? '逻辑路由' : 'Routes'} · {flow.routes.length}
            </button>
          </div>
        ) : (
          <strong>
            {z ? '标注事件' : 'Annotations'} · {flow.events.length}
          </strong>
        )}
        {pages > 1 && (
          <div className="mf-pager">
            <button
              type="button"
              aria-label={z ? '上一页' : 'Previous page'}
              onClick={() => setPage(current - 1)}
              disabled={!current}
            >
              <ChevronLeft size={14} />
            </button>
            {current + 1} / {pages}
            <button
              type="button"
              aria-label={z ? '下一页' : 'Next page'}
              onClick={() => setPage(current + 1)}
              disabled={current + 1 >= pages}
            >
              <ChevronRight size={14} />
            </button>
          </div>
        )}
      </div>
      <div className="mf-list">
        {events.slice(current * size, (current + 1) * size).map((event, i) => {
          const tokens = dispatchTokens(event)
          const detail = join([
            moduleName(event, z),
            identity(event, z),
            groupName(event),
            event.peer && !route(event) ? 'Peer ' + event.peer : undefined,
            event.expert && (z ? '专家 ' : 'Expert ') + event.expert,
            event.loss != null ? 'Loss ' + +event.loss.toFixed(6) : undefined,
          ])
          return (
            <div className="mf-record" data-active={inSpan(event, cursor)} key={i}>
              <button type="button" title={event.name + ' · ' + detail} onClick={() => seek(event.start)}>
                <time>{stamp(event.start)}</time>
                <span>{event.name}</span>
                {route(event) && <b>{route(event)}</b>}
                {tokens != null && <small>{tokens.toLocaleString()} tokens</small>}
                <span>{detail}</span>
              </button>
              <button
                className="mf-inspect"
                type="button"
                title={z ? '查看原始事件' : 'Inspect event'}
                aria-label={(z ? '查看原始事件 ' : 'Inspect ') + event.name}
                onClick={() => inspect(event)}
              >
                <ArrowUpRight size={14} />
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Analysis({
  scope,
  z,
  cursor,
  seek,
  inspect,
}: {
  scope: Scope
  z: boolean
  cursor: number
  seek: Seek
  inspect: Props['inspect']
}) {
  const [step, setStep] = useState('')
  const [layer, setLayer] = useState('')
  const [microbatch, setBatch] = useState('')
  const flow = useMemo(
    () => analyzeFlow(scope, { layer, step, microbatch }),
    [scope, layer, step, microbatch],
  )
  function select(values: string[], value: string, set: (v: string) => void, title: string, all: string) {
    if (!values.length) return null
    return (
      <select aria-label={title} value={value} onChange={(e) => set(e.target.value)}>
        <option value="">{all}</option>
        {values.map((v) => (
          <option key={v} value={v}>
            {title} {v}
          </option>
        ))}
      </select>
    )
  }
  return (
    <div className="mf-analysis">
      <div className="mf-filter">
        {select(scope.steps, step, setStep, z ? '训练步' : 'Step', z ? '全部训练步' : 'All steps')}
        {select(scope.layers, layer, setLayer, z ? '层' : 'Layer', z ? '全部层' : 'All layers')}
        {select(
          scope.batches,
          microbatch,
          setBatch,
          z ? '微批' : 'Microbatch',
          z ? '全部微批' : 'All microbatches',
        )}
        <small>
          {z ? '按原始区间统计 · 不跨 Rank 对齐时钟' : 'Original intervals · independent Rank clocks'}
        </small>
      </div>
      {flow.events.length === 0 ? (
        <div className="mf-empty">{z ? '没有匹配的标注' : 'No matching annotations'}</div>
      ) : (
        <>
          {(flow.groups.length > 0 || flow.experts.length > 0) && (
            <div className="mf-charts">
              {!!flow.groups.length && <Communication {...{ flow, cursor, z, seek }} />}
              {!!flow.experts.length && <Experts {...{ flow, cursor, z, seek }} />}
            </div>
          )}
          {!!flow.routes.length && (
            <p>
              {z
                ? '箭头表示标注的逻辑路由。仅统计当前来源中明确上报专家和 token 数的 MoE Dispatch。峰均比按已上报专家计算。计入路由 '
                : 'Arrows show logical routes. Dispatch counts and the peak ratio cover only experts with explicit token counts in this source. Counted routes '}
              {flow.counted} / {flow.routes.length}
            </p>
          )}
          <Records key={JSON.stringify([layer, step, microbatch])} {...{ flow, cursor, z, seek, inspect }} />
        </>
      )}
    </div>
  )
}

export default function ModelFlow({ events, cursor, lang, seek, inspect }: Props) {
  const scopes = useMemo(() => modelScopes(events), [events])
  const [selected, setSelected] = useState<string>()
  const [open, setOpen] = useState(false)
  // Live record windows can rotate the first event of a rank out of view.
  // Never let that reorder silently change the user's chosen process.
  const scope = useMemo(() => scopes.find((s) => s.key === selected) ?? scopes[0], [scopes, selected])
  const flow = useMemo(() => scope && analyzeFlow(scope), [scope])
  const query = useMemo(() => scope && indexFlow(scope.events), [scope])
  if (!scope || !flow) return null
  const z = lang === 'zh'
  const active = query(cursor)
  const now = active.at(-1)
  const context = source(scope.events[0])
  return (
    <section className="mf-root">
      <div className="mf-summary">
        <strong>
          <Blocks size={15} />
          {z ? '模型标注' : 'Model annotations'}
        </strong>
        {scopes.length > 1 ? (
          <select
            aria-label={z ? '标注来源' : 'Source'}
            value={scopes.indexOf(scope)}
            title={context}
            onChange={(e) => {
              const i = +e.target.value
              setSelected(scopes[i].key)
              seek(scopes[i].events[0].start)
            }}
          >
            {scopes.map((s, i) => (
              <option key={s.key} value={i}>
                {source(s.events[0]) || '—'}
              </option>
            ))}
          </select>
        ) : (
          context && <span title={context}>{context}</span>
        )}
        {now ? (
          <button className="mf-now" type="button" onClick={() => inspect(now)} title={now.name}>
            <span>{now.name}</span>
            <small>{join([!now.module ? moduleName(now, z) : undefined, identity(now, z)])}</small>
            <ArrowUpRight size={13} />
          </button>
        ) : (
          <span className="mf-now">{z ? '此刻无标注' : 'No annotation now'}</span>
        )}
        {!!flow.parallel.length && <small className="mf-tags">{flow.parallel.join(' · ')}</small>}
        {!!flow.experts.length && (
          <small className="mf-tags">
            {z ? '专家' : 'Experts'} × {flow.experts.length}
          </small>
        )}
        <button type="button" className="mf-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? (z ? '收起' : 'Collapse') : z ? '展开分析' : 'Explore'}
          <ChevronDown size={14} />
        </button>
      </div>
      {!!flow.modules.length && <Modules {...{ flow, cursor, seek, z, active }} />}
      {open && <Analysis key={scope.key} {...{ scope, z, cursor, seek, inspect }} />}
    </section>
  )
}
