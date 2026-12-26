import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import { ChartGantt, ChevronLeft, ChevronRight, FileUp, Play, RotateCcw, Search, X } from 'lucide-react'
import type { Lang } from '../types'
import { useTheme } from '../theme'
import { Empty } from './shared'
import { importTrace, overlap } from './traceParser'
import type { EventKind, Span, TraceData } from './traceParser'
import TracePlayback from './TracePlayback'
import './trace.css'

const eventColors = {
  dark: {
    compute: '#39c5bb',
    communication: '#ae91f5',
    phase: '#e8b15b',
    other: '#788998',
  },
  light: {
    compute: '#00786d',
    communication: '#7250bc',
    phase: '#9f5c09',
    other: '#556d7d',
  },
}
const kinds: EventKind[] = ['compute', 'communication', 'phase', 'other']
const pageSize = 50
const pad = 142
const rowHeight = 28
const maxLanes = 64
type Range = [number, number]
function time(us: number) {
  if (us >= 1_000_000) return +(us / 1_000_000).toFixed(4) + ' s'
  if (us >= 1000) return +(us / 1000).toFixed(3) + ' ms'
  return +us.toFixed(3) + ' µs'
}
function names(list: Span[], field: 'rank' | 'device') {
  return Array.from(new Set(list.map((e) => e[field]).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  )
}
function laneName(e: Span) {
  const rank = e.rank ? 'R' + e.rank : 'P' + (e.pid || '?')
  const device = e.device ? ' · D' + e.device : ''
  return rank + device + (e.stream ? ' · S' + e.stream : ' · T' + (e.tid || '?'))
}
interface Lane {
  key: string
  label: string
  spans: Span[]
}
function getLanes(spans: Span[]) {
  const groups = new Map<string, Lane>()
  for (const e of spans) {
    const key = JSON.stringify([e.rank, e.pid, e.device, e.stream, e.stream ? null : e.tid])
    let lane = groups.get(key)
    if (!lane) {
      lane = { key, label: laneName(e), spans: [] }
      groups.set(key, lane)
    }
    lane.spans.push(e)
  }
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
}

interface TrackProps {
  events: Span[]
  selected?: Span
  range: Range
  setRange: (range: Range) => void
  onSelect: (e: Span) => void
  lang: Lang
}
function Tracks({ events, selected, range, setRange, onSelect, lang }: TrackProps) {
  const theme = useTheme()
  const colors = eventColors[theme]
  const all = useMemo(() => getLanes(events), [events])
  const [start, end] = range
  const [width, setWidth] = useState(640)
  const [page, setPage] = useState(0)
  const [drag, setDrag] = useState<Range | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const activePage = Math.min(page, Math.max(0, Math.ceil(all.length / maxLanes) - 1))
  const lanes = useMemo(
    () => all.slice(activePage * maxLanes, (activePage + 1) * maxLanes),
    [all, activePage],
  )
  const height = rowHeight * (lanes.length + 1)
  const z = lang === 'zh'
  useEffect(() => {
    const node = canvas.current!
    const observer = new ResizeObserver(() => setWidth(node.clientWidth))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const node = canvas.current!
    const ctx = node.getContext('2d')
    if (!ctx) return
    const light = theme === 'light'
    const style = getComputedStyle(document.documentElement)
    const mesh = style.getPropertyValue('--line').trim()
    const label = style.getPropertyValue('--muted').trim()
    const text = style.getPropertyValue('--text').trim()
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    node.width = width * dpr
    node.height = height * dpr
    ctx.scale(dpr, dpr)
    const content = width - pad
    const ticks = Math.max(2, Math.floor(content / 130))
    const project = (us: number) => pad + content * ((us - start) / (end - start))
    ctx.font = '11px Menlo, monospace'
    ctx.textBaseline = 'middle'
    for (let n = 0; n <= ticks; n++) {
      const x = pad + (n * content) / ticks
      ctx.fillStyle = light ? mesh : '#26303a'
      ctx.fillRect(x, rowHeight, 0.7, height - rowHeight)
      ctx.fillStyle = light ? label : '#97a5b2'
      ctx.textAlign = n === ticks ? 'right' : 'left'
      ctx.fillText(time(start + (n * (end - start)) / ticks), n === ticks ? x - 3 : x + 3, 14)
    }
    ctx.textAlign = 'left'
    ctx.fillText(z ? '轨道' : 'Track', 8, 14)
    let highlight: [number, number, number] | undefined
    lanes.forEach((lane, row) => {
      const y = (row + 1) * rowHeight
      ctx.fillStyle = light ? mesh : '#202932'
      ctx.fillRect(0, y, width, 0.7)
      ctx.fillStyle = light ? text : '#b8c5ce'
      ctx.fillText(lane.label, 8, y + rowHeight / 2, pad - 14)
      for (const e of lane.spans) {
        const x = Math.max(pad, project(e.start))
        const w = Math.max(1, Math.min(width, project(e.end)) - x)
        ctx.fillStyle = colors[e.kind]
        ctx.fillRect(x, y + 5, w, rowHeight - 10)
        if (w > e.op.length * 7 + 10) {
          ctx.fillStyle = light ? '#ffffff' : '#0c1217'
          ctx.fillText(e.op, x + 5, y + 14)
        }
        if (e === selected) highlight = [x, y, w]
      }
    })
    if (highlight) {
      const [x, y, w] = highlight
      ctx.strokeStyle = light ? text : '#e9f5f5'
      ctx.lineWidth = 1.5
      ctx.strokeRect(x + 0.5, y + 4.5, Math.max(2, w - 1), rowHeight - 9)
    }
  }, [start, end, width, height, lanes, selected, z, theme, colors])
  function x(e: PointerEvent<HTMLCanvasElement>) {
    return Math.min(width, Math.max(pad, e.clientX - e.currentTarget.getBoundingClientRect().left))
  }
  function finish(e: PointerEvent<HTMLCanvasElement>) {
    if (!drag) return
    setDrag(null)
    const a = drag[0],
      b = x(e)
    const stamp = (pos: number) => start + ((end - start) * (pos - pad)) / (width - pad)
    if (Math.abs(a - b) > 5) {
      const from = stamp(Math.min(a, b)),
        to = stamp(Math.max(a, b))
      if (to > from) setRange([from, to])
      return
    }
    const row = Math.floor((e.clientY - e.currentTarget.getBoundingClientRect().top) / rowHeight) - 1
    const target = stamp(b)
    const hit = lanes[row]?.spans.findLast((event) => event.start <= target && event.end >= target)
    if (hit) onSelect(hit)
  }
  return (
    <>
      {all.length > maxLanes && (
        <Pager count={all.length} size={maxLanes} index={activePage} setIndex={setPage} lang={lang} />
      )}
      <div className="vx-tracks">
        <canvas
          ref={canvas}
          style={{ height }}
          onPointerDown={(e) => {
            if (e.button !== 0 || e.nativeEvent.offsetX < pad) return
            e.currentTarget.setPointerCapture(e.pointerId)
            setDrag([x(e), x(e)])
          }}
          onPointerMove={(e) => drag && setDrag([drag[0], x(e)])}
          onPointerUp={finish}
          onPointerCancel={() => setDrag(null)}
        />
        {drag && (
          <div
            className="vx-brush"
            style={{
              left: Math.min(...drag),
              width: Math.abs(drag[1] - drag[0]),
              top: rowHeight,
              height: height - rowHeight,
            }}
          />
        )}
      </div>
    </>
  )
}

function Pager({
  index,
  setIndex,
  count,
  size,
  lang,
}: {
  index: number
  setIndex: (n: number) => void
  count: number
  size: number
  lang: Lang
}) {
  return (
    <div className="vx-pager">
      <span>
        {count ? index * size + 1 : 0}–{Math.min(count, (index + 1) * size)} / {count}
      </span>
      <button
        className="vx-btn vx-icon"
        aria-label={lang === 'zh' ? '上一页' : 'Previous page'}
        disabled={!index}
        onClick={() => setIndex(index - 1)}
      >
        <ChevronLeft size={14} />
      </button>
      <button
        className="vx-btn vx-icon"
        aria-label={lang === 'zh' ? '下一页' : 'Next page'}
        disabled={(index + 1) * size >= count}
        onClick={() => setIndex(index + 1)}
      >
        <ChevronRight size={14} />
      </button>
    </div>
  )
}

function TraceResult({ data, lang }: { data: TraceData; lang: Lang }) {
  const z = lang === 'zh'
  const colors = eventColors[useTheme()]
  const [rank, setRank] = useState('')
  const [device, setDevice] = useState('')
  const [q, setQuery] = useState('')
  const [selection, setSelection] = useState<Span>()
  const [playback, setPlayback] = useState(false)
  const [range, setRange] = useState<Range>([0, data.duration])
  const [page, setPage] = useState(0)
  const ranks = useMemo(() => names(data.events, 'rank'), [data])
  const devices = useMemo(() => names(data.events, 'device'), [data])
  const [start, end] = range
  const group = useMemo(
    () =>
      data.events.filter(
        (e) =>
          (!rank || e.rank === rank) && (!device || e.device === device) && e.start < end && e.end > start,
      ),
    [data, rank, device, start, end],
  )
  const stats = useMemo(() => overlap(group, start, end), [group, start, end])
  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase()
    return term ? group.filter((e) => (e.name + ' ' + e.op).toLowerCase().includes(term)) : group
  }, [group, q])
  const shown = filtered.slice(page * pageSize, (page + 1) * pageSize)
  const search = z ? '筛选事件名称' : 'Filter event names'
  const legend = z ? ['计算', '通信', '阶段', '其他'] : ['Compute', 'Communication', 'Phase', 'Other']
  function reset() {
    setPage(0)
    setSelection(undefined)
  }
  function zoom(next: Range) {
    setRange(next)
    reset()
  }
  function inspect(event: Span) {
    let index = filtered.indexOf(event)
    if (index === -1) {
      setQuery('')
      index = group.indexOf(event)
    }
    setPage(Math.floor(index / pageSize))
    setSelection(event)
    setPlayback(false)
  }
  const toolbar = (
    <>
      <div className="vx-tools">
        <div className="vx-segment">
          <button type="button" aria-pressed={!playback} onClick={() => setPlayback(false)}>
            <ChartGantt size={14} />
            {z ? '事件分析' : 'Events'}
          </button>
          <button type="button" aria-pressed={playback} onClick={() => setPlayback(true)}>
            <Play size={13} />
            {z ? '训练回放' : 'Training playback'}
          </button>
        </div>
        <select
          aria-label="Rank"
          value={rank}
          onChange={(e) => {
            setRank(e.target.value)
            reset()
          }}
        >
          <option value="">{z ? '全部 Rank' : 'All ranks'}</option>
          {ranks.map((r) => (
            <option key={r} value={r}>
              Rank {r}
            </option>
          ))}
        </select>
        <select
          aria-label={z ? '设备' : 'Device'}
          value={device}
          onChange={(e) => {
            setDevice(e.target.value)
            reset()
          }}
        >
          <option value="">{z ? '全部设备' : 'All devices'}</option>
          {devices.map((d) => (
            <option key={d} value={d}>
              {z ? '设备' : 'Device'} {d}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="vx-btn"
          onClick={() => zoom([0, data.duration])}
          disabled={start === 0 && end === data.duration}
        >
          <RotateCcw size={13} />
          {z ? '完整范围' : 'Full range'}
        </button>
        <div className="vx-legend">
          {kinds.map((kind, i) => (
            <span key={kind}>
              <i style={{ background: colors[kind] }} /> {legend[i]}
            </span>
          ))}
        </div>
      </div>
      <div className="vx-stats">
        <div>
          {z ? '窗口时长' : 'Window'}
          <strong>{time(end - start)}</strong>
        </div>
        <div>
          {z ? '区间事件' : 'Spans'}
          <strong>{group.length.toLocaleString()}</strong>
        </div>
        <div>
          {z ? '重叠 / 通信时间' : 'Overlap / comm. time'}
          <strong>
            {stats.ratio == null ? '—' : time(stats.shared) + ' / ' + time(stats.communication)}
          </strong>
        </div>
        <div>
          {z ? '通信重叠率' : 'Comm. overlap'}
          <strong>{stats.ratio == null ? '—' : (100 * stats.ratio).toFixed(1) + '%'}</strong>
        </div>
      </div>
      <p className="vx-note">
        {z
          ? '仅对同一 Rank、进程、设备内可识别的计算与通信 kernel 分别取并集，再按通信时长汇总。信息不足时留空。跨机时钟未经对齐。'
          : 'Union of identified compute and communication kernels per rank, process and device. Weighted by comparable communication time. Clocks across hosts are not aligned.'}
      </p>
    </>
  )
  if (playback) {
    return (
      <>
        {toolbar}
        <TracePlayback
          key={JSON.stringify([rank, device, start, end])}
          events={group}
          range={range}
          selection={selection}
          colors={colors}
          formatTime={time}
          lang={lang}
          inspect={inspect}
        />
      </>
    )
  }
  return (
    <>
      {toolbar}
      {filtered.length > 0 ? (
        <Tracks
          events={filtered}
          selected={selection}
          range={range}
          setRange={zoom}
          lang={lang}
          onSelect={inspect}
        />
      ) : (
        <div className="vx-blank">
          <Empty text={z ? '没有符合条件的事件' : 'No matching events'} />
        </div>
      )}
      <div className="vx-foot">
        <span>
          {time(start)} – {time(end)} · t₀ {data.origin} µs
        </span>
        <span>{z ? '拖选放大 · 点击事件查看详情' : 'Drag to zoom · Click a span for details'}</span>
      </div>
      {selection && (
        <div className="vx-event">
          <button
            type="button"
            className="vx-btn vx-icon"
            aria-label={z ? '关闭' : 'Close'}
            onClick={() => setSelection(undefined)}
          >
            <X size={14} />
          </button>
          <strong>{selection.name}</strong>
          <div>
            {selection.category || '—'} · PID {selection.pid || '—'} · TID {selection.tid || '—'} · Rank{' '}
            {selection.rank || '—'}
            {' · Device '}
            {selection.device || '—'} · Stream {selection.stream || '—'}
          </div>
          <div>
            {+selection.start.toFixed(3)} – {+selection.end.toFixed(3)} µs ·{' '}
            {time(selection.end - selection.start)}
          </div>
        </div>
      )}
      <div className="vx-tools vx-event-tools">
        <label className="vx-query">
          <Search size={14} />
          <input
            type="search"
            aria-label={search}
            placeholder={search}
            value={q}
            onChange={(e) => {
              setQuery(e.target.value)
              reset()
            }}
          />
        </label>
        <Pager
          index={page}
          setIndex={(n) => {
            setPage(n)
            setSelection(undefined)
          }}
          count={filtered.length}
          size={pageSize}
          lang={lang}
        />
      </div>
      <div className="vx-scroll">
        <table className="vx-table vx-events">
          <thead>
            <tr>
              <th>{z ? '事件' : 'Event'}</th>
              <th>{z ? '原始名称' : 'Name'}</th>
              <th>Rank</th>
              <th>{z ? '设备' : 'Device'}</th>
              <th>Stream</th>
              <th>{z ? '开始' : 'Start'} · µs</th>
              <th>{z ? '时长' : 'Duration'} · µs</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((event, i) => (
              <tr key={i} data-selected={event === selection}>
                <td>
                  <button type="button" onClick={() => setSelection(event)}>
                    <i className="vx-dot" style={{ background: colors[event.kind] }} /> {event.op}
                  </button>
                </td>
                <td className="vx-copy" title={event.name}>
                  <button type="button" onClick={() => setSelection(event)}>
                    {event.name}
                  </button>
                </td>
                <td>{event.rank || '—'}</td>
                <td>{event.device || '—'}</td>
                <td>{event.stream || '—'}</td>
                <td>{+event.start.toFixed(3)}</td>
                <td>{+(event.end - event.start).toFixed(3)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="vx-note">
        {z
          ? '仅分析持续时间事件。已跳过 ' +
            data.skipped +
            ' 个元数据、瞬时或无效记录。按名称筛选只影响轨道和明细，保留窗口统计。'
          : 'Duration events only. Skipped ' +
            data.skipped +
            ' metadata, instant or invalid records. Name filters change tracks and rows only.'}
      </p>
    </>
  )
}

export default function Trace({ lang }: { lang: Lang }) {
  const z = lang === 'zh'
  const [trace, setTrace] = useState<{ name: string; data: TraceData; id: number }>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [hover, setHover] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  async function open(file?: File) {
    if (!file) return
    const id = ++sequence.current
    setError('')
    setLoading(true)
    try {
      const data = await importTrace(file)
      if (id === sequence.current) setTrace({ name: file.name, data, id })
    } catch (error) {
      if (id === sequence.current) setError(error instanceof Error ? error.message : 'format')
    } finally {
      if (id === sequence.current) setLoading(false)
    }
  }
  return (
    <section
      className="vx-root vx-trace"
      data-drag={hover}
      onDragOver={(e) => {
        e.preventDefault()
        setHover(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHover(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setHover(false)
        void open(e.dataTransfer.files[0])
      }}
    >
      <div className="vx-header">
        <h2>{z ? '离线追踪' : 'Offline trace'}</h2>
        <input
          ref={input}
          hidden
          type="file"
          accept=".json,.gz,.trace,application/json"
          onChange={(e) => {
            void open(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        <button type="button" className="vx-btn" onClick={() => input.current?.click()} disabled={loading}>
          <FileUp size={15} />
          {loading ? (z ? '读取中…' : 'Reading…') : z ? '导入 Trace' : 'Import trace'}
        </button>
        {trace && (
          <div className="vx-source">
            {trace.name}
            <button
              type="button"
              className="vx-btn vx-icon"
              disabled={loading}
              title={z ? '移除追踪' : 'Clear trace'}
              onClick={() => {
                setTrace(undefined)
                setError('')
              }}
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
      {error && (
        <p className="vx-file-error" role="alert">
          {error === 'large'
            ? z
              ? '文件或解压后的内容超过 96 MiB。'
              : 'The file or decompressed content exceeds 96 MiB.'
            : error === 'empty'
              ? z
                ? '未找到有效的 X 或 B/E 时长事件。'
                : 'No valid X or B/E spans found.'
              : z
                ? '无法读取。请选择 Chrome Trace 格式的 JSON 或 JSON.GZ 文件。'
                : 'Could not read file. Choose Chrome Trace JSON or JSON.GZ.'}
        </p>
      )}
      {trace ? (
        <TraceResult key={trace.id} data={trace.data} lang={lang} />
      ) : (
        <button type="button" className="vx-drop" disabled={loading} onClick={() => input.current?.click()}>
          <FileUp size={30} strokeWidth={1.4} />
          <strong>
            {z ? '拖入 PyTorch Profiler 或 Chrome Trace' : 'Drop a PyTorch Profiler or Chrome trace'}
          </strong>
          <span>JSON · JSON.GZ · ≤ 96 MiB</span>
          <span>
            {z ? '仅在本机读取，不启动远程追踪。' : 'Local analysis only. No remote profiling is started.'}
          </span>
        </button>
      )}
    </section>
  )
}
