import { memo, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { fmt, lookup, stamp } from '../model'
import type { Lang, Sample } from '../types'
import { buildBands, trainingWindow, type Band } from './trainingBands'
import './training.css'

interface Props {
  rows: Sample[]
  at: number | null
  selected: number | null
  lang: Lang
  select: (index: number) => void
  seek: (time: number | null) => void
  available?: boolean
}
const opacity = (value: number) => (value === 0 ? 0.12 : 0.19 + value * 0.081)
const Paint = memo(function Paint({ band }: { band: Band }) {
  return (
    <svg viewBox="0 0 6000 16" preserveAspectRatio="none" aria-hidden>
      {band.stripes.map((paths, stripe) => (
        <g key={stripe} className={'ta-stripe ta-s' + stripe}>
          {paths.map((d, value) => (d ? <path key={value} d={d} opacity={opacity(value)} /> : null))}
          {band.tip[stripe] != null && (
            <line
              x1={6000}
              x2={6000}
              y1={[0, 8, 12.5][stripe]}
              y2={[7, 11.5, 16][stripe]}
              vectorEffect="non-scaling-stroke"
              strokeWidth={6}
              opacity={opacity(band.tip[stripe])}
            />
          )}
        </g>
      ))}
    </svg>
  )
})

function Detail({ frame, ts, index, z }: { frame?: Sample; ts: number; index: number; z: boolean }) {
  const gpu = frame?.gpus.find((g) => g.index === index)
  const tasks = frame?.processes?.filter((p) => p.gpu === index)
  const first = tasks?.[0]
  return (
    <div className="ta-detail" role="tooltip">
      <time>{stamp(frame?.ts ?? ts)}</time>
      <b>
        {gpu?.vendor === 'Ascend' ? 'NPU' : 'GPU'} {index}
      </b>
      {!gpu ? (
        <span>{z ? '缺测' : 'No sample'}</span>
      ) : (
        <>
          <span>
            <i className="ta-s0" />
            {gpu.vendor === 'Ascend' ? 'AICore' : z ? '忙碌' : 'Busy'} {fmt(gpu.util, '%')}
          </span>
          <span>
            <i className="ta-s1" />
            {z ? '显存读写' : 'Mem I/O'} {fmt(gpu.memUtil, '%')}
          </span>
          <span>
            <i className="ta-s2" />
            PCIe RX {fmt(gpu.rx, '', 1)} · TX {fmt(gpu.tx, '', 1)} MB/s
          </span>
          <span className="ta-task">
            {z ? '进程' : 'Jobs'} {tasks?.length ?? '—'}
            {first ? ' · ' + first.name + ' #' + first.pid : ''}
          </span>
        </>
      )}
    </div>
  )
}

export default function TrainingActivity({
  rows,
  at,
  selected,
  lang,
  select,
  seek,
  available = true,
}: Props) {
  const z = lang === 'zh'
  const [hover, setHover] = useState<{ index: number; ts: number }>()
  const [scrubWindow, setScrubWindow] = useState<{ start: number; end: number }>()
  const scroll = useRef<HTMLDivElement>(null)
  const { start, end } = scrubWindow ?? trainingWindow(rows, at)
  const span = Math.max(end - start, 1)
  const bands = useMemo(() => buildBands(rows, start, end), [rows, start, end])
  const current = at == null ? (available ? rows.at(-1) : undefined) : lookup(rows, at)
  const showCursor = available || at != null
  const pos = (ts: number) => Math.min(1, Math.max(0, (ts - start) / span)) * 100 + '%'
  const hoverFrame = hover && lookup(rows, hover.ts)
  useEffect(() => {
    const list = scroll.current
    const lane = list?.querySelector<HTMLElement>('[aria-pressed=true]')
    if (!list || !lane) return
    const box = lane.getBoundingClientRect()
    const rect = list.getBoundingClientRect()
    const axis = list.firstElementChild?.clientHeight ?? 0
    if (box.top < rect.top + axis) list.scrollTop += box.top - rect.top - axis
    else if (box.bottom > rect.bottom) list.scrollTop += box.bottom - rect.bottom
  }, [selected, bands.length])
  function point(e: PointerEvent<HTMLDivElement>, index: number, drag: boolean) {
    const box = e.currentTarget.getBoundingClientRect()
    const x = Math.min(box.width, Math.max(0, e.clientX - box.left))
    const ts = x >= box.width - 3 ? end : Math.round(start + (span * x) / box.width)
    if (drag && (e.clientY < box.top || e.clientY >= box.bottom)) {
      const lane = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.ta-lane')
      if (lane && scroll.current?.contains(lane)) index = Number(lane.dataset.index)
    }
    setHover({ ts, index })
    if (drag) {
      select(index)
      seek(ts)
    }
  }
  if (!bands.length)
    return <div className="empty">{z ? '此区间暂无设备采样' : 'No device samples in this window'}</div>
  const npu = bands.every((b) => b.vendor === 'Ascend')
  return (
    <section className="training-activity" aria-label={z ? '训练负载' : 'Training activity'}>
      <div ref={scroll} className="ta-scroll" onScroll={() => setHover(undefined)}>
        <div className="ta-axis">
          <span>{z ? '设备' : 'Device'}</span>
          <div>
            {Array.from({ length: 7 }, (_, i) => (
              <time key={i} style={{ left: (i / 6) * 100 + '%' }}>
                {stamp(start + (span * i) / 6)}
              </time>
            ))}
          </div>
          <span>{npu ? 'AICore' : z ? '忙碌' : 'Busy'}</span>
          <span>{z ? '进程' : 'Procs'}</span>
        </div>
        {bands.map((b) => {
          const g = current?.gpus.find((g) => g.index === b.index)
          const tasks = current?.processes?.filter((p) => p.gpu === b.index)
          return (
            <div
              className="ta-lane"
              key={b.index}
              data-index={b.index}
              data-active={selected === b.index}
              data-hover={hover?.index === b.index}
            >
              <button type="button" aria-pressed={selected === b.index} onClick={() => select(b.index)}>
                <i />
                {b.vendor === 'Ascend' ? 'NPU' : 'GPU'} {b.index}
              </button>
              <div
                className="ta-cells"
                onPointerDown={(e) => {
                  if (e.button !== 0) return
                  e.currentTarget.setPointerCapture(e.pointerId)
                  setScrubWindow({ start, end })
                  point(e, b.index, true)
                }}
                onPointerMove={(e) => point(e, b.index, e.currentTarget.hasPointerCapture(e.pointerId))}
                onLostPointerCapture={() => setScrubWindow(undefined)}
                onPointerLeave={() => setHover(undefined)}
                onPointerCancel={() => setHover(undefined)}
              >
                <Paint band={b} />
                {showCursor && <i className="ta-cursor" style={{ left: pos(at ?? end) }} />}
                {hover && <i className="ta-hover" style={{ left: pos(hover.ts) }} />}
              </div>
              <span className="ta-util">{fmt(g?.util, '%')}</span>
              <span className="ta-count" title={tasks?.map((p) => p.name + ' #' + p.pid).join('\n')}>
                {g ? (tasks?.length ?? '—') : '—'}
              </span>
            </div>
          )
        })}
      </div>
      <footer>
        {hover ? (
          <Detail frame={hoverFrame} ts={hover.ts} index={hover.index} z={z} />
        ) : (
          <div className="ta-key">
            <span>
              <i className="ta-s0" />
              {npu ? 'AICore' : z ? 'GPU 忙碌' : 'GPU busy'} 0–100%
            </span>
            <span>
              <i className="ta-s1" />
              {z ? '显存读写活动' : 'Memory activity'} 0–100%
            </span>
            <span>
              <i className="ta-s2" />
              PCIe RX + TX 0–32 GB/s
            </span>
            <span>{z ? '空白为缺测 · 拖动定位' : 'Gaps are missing · Drag to scrub'}</span>
          </div>
        )}
      </footer>
    </section>
  )
}
