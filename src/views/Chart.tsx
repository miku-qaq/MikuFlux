import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import { History, RotateCcw, X } from 'lucide-react'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent, AxisPointerComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { Lang, Sample } from '../types'
import { nearestBefore } from '../model'
import { useTheme } from '../theme'
import {
  analyzeSeries,
  clock,
  deviceName,
  display,
  matchingDevice,
  timeLabel,
  trendPath,
  type ChartMetric,
} from './metrics'
import { Empty } from './shared'
import './Chart.css'

echarts.use([LineChart, GridComponent, TooltipComponent, AxisPointerComponent, CanvasRenderer])

const windows = [60, 300, 900, 3600, 86400]
const labels = ['1m', '5m', '15m', '1h', '24h']
// Use the same palette for canvas lines, hover markers and the DOM legend.
const scales = {
  dark: ['#44d1bd', '#81acff', '#bc99ff', '#f1ba72', '#f28490', '#72d9fd', '#b1da86', '#dd8acd'],
  light: ['#007b70', '#285fce', '#7743c5', '#ae5a05', '#c43352', '#006d99', '#517512', '#a43f89'],
}
const metrics: Record<ChartMetric, [string, string, string]> = {
  util: ['利用率', 'Utilization', '%'],
  memUsed: ['显存用量', 'Memory used', 'MiB'],
  memUtil: ['显存活动', 'Memory activity', '%'],
  temp: ['温度', 'Temperature', '°C'],
  power: ['功耗', 'Power', 'W'],
  rx: ['PCIe RX', 'PCIe RX', 'MB/s'],
  tx: ['PCIe TX', 'PCIe TX', 'MB/s'],
  nvRx: ['NVLink RX', 'NVLink RX', 'MB/s'],
  nvTx: ['NVLink TX', 'NVLink TX', 'MB/s'],
  clock: ['核心频率', 'Core clock', 'MHz'],
  memClock: ['显存频率', 'Memory clock', 'MHz'],
  ecc: ['ECC 错误', 'ECC errors', ''],
}

interface ChartProps {
  lang: Lang
  sample: Sample
  history: Sample[]
  range?: number
  onRange?: (seconds: number) => void
  onSeek?: (ts: number) => void
  expanded: boolean
  inactive: boolean
}
interface Drag {
  x: number
  to: number
  from: number
}

export default function Chart({
  lang,
  sample,
  history,
  range: externalRange,
  onRange,
  onSeek,
  expanded,
  inactive,
}: ChartProps) {
  const z = lang === 'zh'
  const theme = useTheme()
  const palette = scales[theme]
  const [metric, setMetric] = useState<ChartMetric>('util')
  const [pin, setPin] = useState<number | null>(null)
  const [localRange, setRange] = useState(300)
  const range = externalRange ?? localRange
  const [zoom, setZoom] = useState<[number, number] | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [hidden, setHidden] = useState<number[]>([])
  const [width, setWidth] = useState(720)
  const root = useRef<HTMLDivElement>(null)
  const chart = useRef<echarts.EChartsType | null>(null)
  const start = zoom?.[0] ?? sample.ts - range * 1000
  const end = zoom?.[1] ?? sample.ts
  const unit = metrics[metric][2]
  const reset = z ? '恢复时间范围' : 'Reset time range'
  const visible = useMemo(
    () => new Set(sample.gpus.map((g) => g.index).filter((i) => !hidden.includes(i))),
    [sample.gpus, hidden],
  )
  const data = useMemo(
    () =>
      inactive ? null : analyzeSeries(sample, history, metric, start, end, width, expanded ? visible : null),
    [sample, history, metric, start, end, width, visible, expanded, inactive],
  )
  const pinned = pin == null || !expanded || !data ? undefined : data.frames[nearestBefore(data.frames, pin)]
  const fixed = pinned && pinned.ts === pin ? pinned : undefined

  useEffect(() => {
    const node = root.current
    if (!node || inactive) return
    const instance = echarts.init(node, undefined, {
      renderer: 'canvas',
      devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    })
    chart.current = instance
    const observer = new ResizeObserver(() => {
      if (!node.clientWidth || !node.clientHeight) return
      instance.resize()
      setWidth(node.clientWidth)
    })
    observer.observe(node)
    return () => {
      observer.disconnect()
      instance.dispose()
      chart.current = null
    }
  }, [inactive])

  useEffect(() => {
    if (zoom && (sample.ts < zoom[1] || sample.ts - range * 1000 > zoom[1])) setZoom(null)
  }, [zoom, sample.ts, range])

  useEffect(() => {
    if (pin != null && (pin < start || pin > end || pin > sample.ts)) setPin(null)
  }, [pin, start, end, sample.ts])

  useEffect(() => {
    if (!chart.current || !data) return
    const light = theme === 'light'
    const style = getComputedStyle(document.documentElement)
    const ink = (key: string) => style.getPropertyValue('--' + key).trim()
    const axis = {
      color: light ? ink('muted') : '#94a3af',
      fontSize: 11,
      fontFamily: 'SF Mono, Menlo, monospace',
    }
    const series = sample.gpus.flatMap((g, i) => {
      if (hidden.includes(g.index)) return []
      const color = palette[i % palette.length]
      const line = data.lines[i]
      const isolated = (n: number) =>
        line[n][1] != null && line[n - 1]?.[1] == null && line[n + 1]?.[1] == null
      return [
        {
          type: 'line',
          name: deviceName(g),
          data: line,
          showSymbol: line.some((_, n) => isolated(n)),
          symbol: 'circle',
          clip: true,
          symbolSize: (_: unknown, p: { dataIndex: number }) => (isolated(p.dataIndex) ? 4 : 0),
          connectNulls: false,
          smooth: false,
          lineStyle: { color, width: 1.65, type: i < palette.length ? 'solid' : 'dashed' },
          itemStyle: { color },
        },
      ]
    })
    chart.current.setOption(
      {
        animation: false,
        grid: { left: 58, right: 39, top: 19, bottom: 33, outerBoundsMode: 'none' },
        tooltip: {
          trigger: 'axis',
          renderMode: 'richText',
          confine: true,
          transitionDuration: 0,
          backgroundColor: light ? ink('panel') : '#171e26',
          borderColor: light ? '#b9cad2' : '#344453',
          shadowColor: light ? 'rgba(32, 57, 69, 0.12)' : 'rgba(0, 0, 0, 0.2)',
          axisPointer: {
            type: 'cross',
            snap: true,
            lineStyle: { color: ink('dim'), type: 'dashed' },
            crossStyle: { color: ink('dim'), type: 'dashed' },
            label: {
              color: light ? '#fff' : '#edf3f5',
              backgroundColor: '#31424c',
              fontSize: 10,
              formatter: (p: { axisDimension: string; value: number }) =>
                p.axisDimension === 'x'
                  ? timeLabel(p.value, sample.ts, end - start < 10000)
                  : String(+p.value.toFixed(2)),
            },
          },
          // Different series may have different extrema inside a single pixel.
          // Always read the original frame for all devices at the snapped time.
          formatter: (params: { axisValue: number; seriesName: string; marker?: string }[]) => {
            const ts = Number(params[0]?.axisValue)
            if (!Number.isFinite(ts)) return ''
            const frame = data.frames[nearestBefore(data.frames, ts)]
            if (!frame || frame.ts !== ts)
              return timeLabel(ts, sample.ts, true) + (z ? '  缺测' : '  No sample')
            const rows = sample.gpus.flatMap((gpu) => {
              if (hidden.includes(gpu.index)) return []
              const value = matchingDevice(gpu, frame)?.[metric]
              const marker = params.find((item) => item.seriesName === deviceName(gpu))?.marker ?? '·'
              return [
                marker +
                  '  ' +
                  deviceName(gpu) +
                  '    ' +
                  (value == null ? '—' : display(value, 3) + ' ' + unit),
              ]
            })
            return [timeLabel(ts, sample.ts, true), ...rows].join('\n')
          },
          textStyle: { color: ink('text'), fontSize: 12, lineHeight: 21 },
        },
        xAxis: {
          type: 'time',
          min: start,
          max: end,
          boundaryGap: [0, 0],
          splitNumber: Math.max(2, Math.floor(width / 120)),
          axisLabel: {
            ...axis,
            formatter: (ts: number) => (end - start < 10000 ? timeLabel(ts, sample.ts, true) : clock(ts)),
            hideOverlap: true,
          },
          axisLine: { lineStyle: { color: light ? '#bccad2' : '#2a343e' } },
          axisTick: { show: false },
        },
        yAxis: {
          type: 'value',
          min: 0,
          max: unit === '%' ? 100 : undefined,
          interval: unit === '%' ? 25 : undefined,
          minInterval: metric === 'ecc' ? 1 : undefined,
          splitNumber: 4,
          axisLabel: {
            ...axis,
            formatter: (v: number) => (Math.abs(v) >= 10000 ? +(v / 1000).toFixed(1) + 'k' : v),
          },
          splitLine: { lineStyle: { color: light ? ink('line') : '#212a33' } },
        },
        series,
      },
      { replaceMerge: ['series'] },
    )
  }, [sample, data, metric, start, end, width, hidden, unit, z, theme, palette])

  function position(e: PointerEvent<HTMLDivElement>) {
    return Math.max(
      58,
      Math.min(e.currentTarget.clientWidth - 39, e.clientX - e.currentTarget.getBoundingClientRect().left),
    )
  }
  function timestamp(x: number) {
    return Number(chart.current?.convertFromPixel({ xAxisIndex: 0 }, x))
  }
  function down(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !chart.current) return
    const x = position(e)
    e.currentTarget.setPointerCapture(e.pointerId)
    setDrag({ x, to: x, from: timestamp(x) })
  }
  function up(e: PointerEvent<HTMLDivElement>) {
    if (!drag) return
    const x = position(e)
    setDrag(null)
    if (Math.abs(x - drag.x) < 8) {
      if (expanded && data) {
        const ts = timestamp(x)
        const i = nearestBefore(data.frames, ts)
        const before = data.frames[i]
        const after = data.frames[i + 1]
        const closest = after && (!before || after.ts - ts < ts - before.ts) ? after : before
        setPin(closest && Math.abs(closest.ts - ts) <= closest.interval * 750 ? closest.ts : null)
      }
      return
    }
    const to = timestamp(x)
    const a = Math.max(start, Math.floor(Math.min(drag.from, to)))
    const b = Math.min(end, Math.ceil(Math.max(drag.from, to)))
    if (b - a >= 1000) {
      setPin(null)
      setZoom([a, b])
    }
  }
  if (!data) return null
  const empty = !data.lines.some(
    (line, i) => visible.has(sample.gpus[i].index) && line.some((p) => p[1] != null),
  )
  const first = data.frames[0]
  const last = data.frames.at(-1)
  const partial =
    first && last && (first.ts - start > first.interval * 1500 || end - last.ts > last.interval * 1500)
  const shown = fixed ?? last
  return (
    <div className={'vx-chart' + (expanded ? ' vx-expanded' : '')}>
      <div className="vx-tools">
        <select
          aria-label={z ? '指标' : 'Metric'}
          value={metric}
          onChange={(e) => setMetric(e.target.value as ChartMetric)}
        >
          {(Object.keys(metrics) as ChartMetric[]).map((m) => (
            <option key={m} value={m}>
              {m === 'util' && sample.gpus.every((g) => g.vendor === 'Ascend')
                ? 'AICore'
                : metrics[m][z ? 0 : 1]}
              {metrics[m][2] && ' · ' + metrics[m][2]}
            </option>
          ))}
        </select>
        <div className="vx-legend">
          {sample.gpus.map((g, i) => (
            <button
              type="button"
              key={g.index}
              aria-pressed={!hidden.includes(g.index)}
              title={z ? '切换曲线' : 'Toggle series'}
              onClick={() =>
                setHidden((prev) =>
                  prev.includes(g.index) ? prev.filter((id) => id !== g.index) : [...prev, g.index],
                )
              }
            >
              <i style={{ background: palette[i % palette.length] }} />
              {deviceName(g)}
            </button>
          ))}
        </div>
        <div className="vx-segment vx-presets">
          {windows.map((w, i) => (
            <button
              type="button"
              key={w}
              aria-pressed={range === w && !zoom}
              onClick={() => {
                setRange(w)
                setPin(null)
                setZoom(null)
                onRange?.(w)
              }}
            >
              {labels[i]}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="vx-btn vx-icon"
          title={reset}
          aria-label={reset}
          disabled={!zoom}
          onClick={() => {
            setZoom(null)
            setPin(null)
          }}
        >
          <RotateCcw size={14} />
        </button>
      </div>
      <div
        className="vx-plot"
        onPointerDown={down}
        onPointerMove={(e) => drag && setDrag({ ...drag, to: position(e) })}
        onPointerUp={up}
        onPointerCancel={() => setDrag(null)}
        onDoubleClick={() => {
          setZoom(null)
          setPin(null)
        }}
      >
        <div ref={root} className="vx-chart-target" />
        {fixed && (
          <div className="vx-pin">
            <i style={{ left: (100 * (fixed.ts - start)) / (end - start) + '%' }} />
          </div>
        )}
        {drag && (
          <div
            className="vx-brush"
            style={{ left: Math.min(drag.x, drag.to), width: Math.abs(drag.to - drag.x) }}
          />
        )}
        {empty && (
          <Empty
            text={
              !visible.size
                ? z
                  ? '所有曲线已隐藏'
                  : 'All series are hidden'
                : z
                  ? '没有可显示的测量值'
                  : 'No visible measurements'
            }
          />
        )}
      </div>
      <div className="vx-foot">
        <span>
          {timeLabel(start, sample.ts)} – {timeLabel(end, sample.ts)}
          {partial &&
            (z ? ' · 采样 ' : ' · Samples ') +
              timeLabel(first.ts, sample.ts) +
              ' – ' +
              timeLabel(last.ts, sample.ts)}
          {data.gaps > 0 && (z ? ' · 采样中断 ' + data.gaps + ' 次' : ' · Gaps ' + data.gaps)}
        </span>
        <span>
          {expanded
            ? z
              ? '点击锁定采样 · 拖选放大 · 双击复位'
              : 'Click to pin · Drag to zoom · Double-click to reset'
            : z
              ? '拖选放大 · 双击复位 · 点击图例隐藏曲线'
              : 'Drag to zoom · Double-click to reset · Click legend to hide'}
        </span>
      </div>
      {expanded && (
        <Comparison
          {...{ data, lang, sample, palette, visible, unit, metric, shown, onSeek, start, end }}
          pinned={!!fixed}
          pin={setPin}
          showAll={() => setHidden([])}
        />
      )}
    </div>
  )
}

interface ComparisonProps {
  data: ReturnType<typeof analyzeSeries>
  lang: Lang
  sample: Sample
  palette: string[]
  visible: Set<number>
  metric: ChartMetric
  unit: string
  shown?: Sample
  pinned: boolean
  pin: (ts: number | null) => void
  onSeek?: (ts: number) => void
  showAll: () => void
  start: number
  end: number
}
function Comparison({
  data,
  sample,
  lang,
  metric,
  unit,
  palette,
  visible,
  shown,
  pinned,
  pin,
  onSeek,
  showAll,
  start,
  end,
}: ComparisonProps) {
  const z = lang === 'zh'
  const spread = data.largest
  const stamps = (ts: number) => timeLabel(ts, sample.ts, true)
  const precision = unit === 'MB/s' ? 3 : 1
  const trends = useMemo(() => {
    const top = unit === '%' ? 100 : Math.max(1, ...data.stats.map((s) => s.max?.value ?? 0))
    return data.lines.map((line, i) => (data.stats[i].count ? trendPath(line, start, end, top) : ''))
  }, [data, unit, start, end])
  function extreme(reading: { ts: number; value: number } | null) {
    if (!reading) return '—'
    return (
      <button
        type="button"
        className="cmp-reading"
        title={z ? '锁定此时刻' : 'Pin this sample'}
        onClick={() => pin(reading.ts)}
        data-highlight={pinned && reading.ts === shown?.ts}
      >
        {display(reading.value, precision)}
        <time>{stamps(reading.ts)}</time>
      </button>
    )
  }
  return (
    <section className="vx-comparison">
      <div className="cmp-bar">
        <strong>
          {z ? '区间对比' : 'Window comparison'}
          {unit && ' · ' + unit}
        </strong>
        {visible.size >= 2 &&
          (spread ? (
            <button
              type="button"
              className="cmp-gap"
              title={
                z
                  ? '同一时刻可见设备中已上报值的最大差距，点击锁定该帧'
                  : 'Largest difference at one instant among reporting devices. Click to pin.'
              }
              onClick={() => pin(spread.ts)}
            >
              {z ? '最大同帧差' : 'Widest gap'}{' '}
              <b>
                {display(spread.delta, precision)} {unit === '%' ? (z ? '个百分点' : 'pp') : unit}
              </b>
              <span>
                {deviceName(spread.high)} − {deviceName(spread.low)}
              </span>
              <time>{stamps(spread.ts)}</time>
              {spread.reporting < visible.size && (
                <small>
                  {spread.reporting} / {visible.size} {z ? '有值' : 'reporting'}
                </small>
              )}
            </button>
          ) : (
            <span>{z ? '没有两张卡在同一帧上报数值' : 'No two devices reported together'}</span>
          ))}
        {visible.size < sample.gpus.length && (
          <button type="button" className="cmp-show" onClick={showAll}>
            {z ? '显示全部' : 'Show all'}
          </button>
        )}
      </div>
      {visible.size > 0 && (
        <>
          <div className="vx-scroll">
            <table className="vx-table cmp-table">
              <thead>
                <tr>
                  <th>{z ? '设备' : 'Device'}</th>
                  <th className="cmp-trend">{z ? '趋势 · 统一刻度' : 'Trend · shared scale'}</th>
                  <th>
                    {pinned ? (z ? '已锁定' : 'Pinned') : z ? '末次采样' : 'Last sample'}{' '}
                    <time>{shown ? stamps(shown.ts) : '—'}</time>
                  </th>
                  <th>{z ? '均值' : 'Mean'}</th>
                  <th>{z ? '最低值' : 'Min'}</th>
                  <th>{z ? '峰值' : 'Peak'}</th>
                  <th>{z ? '有效 / 已采样' : 'Valid / received'}</th>
                </tr>
              </thead>
              <tbody>
                {sample.gpus.map((gpu, i) => {
                  if (!visible.has(gpu.index)) return null
                  const stat = data.stats[i]
                  const value = shown && matchingDevice(gpu, shown)?.[metric]
                  return (
                    <tr key={gpu.index}>
                      <td>
                        <i className="vx-dot" style={{ background: palette[i % palette.length] }} />{' '}
                        {deviceName(gpu)}
                      </td>
                      <td className="cmp-trend">
                        <svg aria-hidden viewBox="0 0 240 22" preserveAspectRatio="none">
                          {trends[i] && (
                            <path
                              d={trends[i]}
                              stroke={palette[i % palette.length]}
                              strokeWidth={1.3}
                              vectorEffect="non-scaling-stroke"
                              strokeLinecap="round"
                              fill="none"
                            />
                          )}
                          {pinned && shown && (
                            <path
                              stroke="var(--text)"
                              vectorEffect="non-scaling-stroke"
                              d={'M' + (240 * (shown.ts - start)) / (end - start) + ' 0v22'}
                            />
                          )}
                        </svg>
                      </td>
                      <td data-pinned={pinned}>{display(value, precision)}</td>
                      <td>{display(stat.mean, precision)}</td>
                      <td>{extreme(stat.min)}</td>
                      <td>{extreme(stat.max)}</td>
                      <td data-partial={stat.count < data.frames.length}>
                        {stat.count} / {data.frames.length}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="cmp-bottom">
            <span>
              {z
                ? '均值按有效采样计算，点击峰值或最低值锁定同一时刻。'
                : 'Mean of reported samples. Click a peak or minimum to pin that instant.'}
            </span>
            {pinned && shown && (
              <>
                <button type="button" className="vx-btn" onClick={() => pin(null)}>
                  <X size={13} />
                  {z ? '解除锁定' : 'Unpin'}
                </button>
                {onSeek && (
                  <button type="button" className="vx-btn" onClick={() => onSeek(shown.ts)}>
                    <History size={13} />
                    {z ? '定位到历史' : 'Go to history'}
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </section>
  )
}
