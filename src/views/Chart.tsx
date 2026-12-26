import { useEffect, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import { RotateCcw } from 'lucide-react'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent, AxisPointerComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { Lang, Metric, Sample } from '../types'
import { nearestBefore } from '../model'
import { useTheme } from '../theme'
import { buildSeries, clock, deviceName, display, matchingDevice } from './metrics'
import { Empty } from './shared'

echarts.use([LineChart, GridComponent, TooltipComponent, AxisPointerComponent, CanvasRenderer])

const windows = [60, 300, 900, 3600, 86400]
const labels = ['1m', '5m', '15m', '1h', '24h']
// Use the same palette for canvas lines, hover markers and the DOM legend.
const scales = {
  dark: ['#44d1bd', '#81acff', '#bc99ff', '#f1ba72', '#f28490', '#72d9fd', '#b1da86', '#dd8acd'],
  light: ['#007b70', '#285fce', '#7743c5', '#ae5a05', '#c43352', '#006d99', '#517512', '#a43f89'],
}
const metrics: Record<Metric, [string, string, string]> = {
  util: ['利用率', 'Utilization', '%'],
  memUsed: ['显存用量', 'Memory used', 'MiB'],
  memUtil: ['显存活动', 'Memory activity', '%'],
  temp: ['温度', 'Temperature', '°C'],
  power: ['功耗', 'Power', 'W'],
  rx: ['PCIe RX', 'PCIe RX', 'MB/s'],
  tx: ['PCIe TX', 'PCIe TX', 'MB/s'],
  nvRx: ['NVLink RX', 'NVLink RX', 'MB/s'],
  nvTx: ['NVLink TX', 'NVLink TX', 'MB/s'],
}

interface ChartProps {
  lang: Lang
  sample: Sample
  history: Sample[]
  range?: number
  onRange?: (seconds: number) => void
  expanded: boolean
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
  expanded,
}: ChartProps) {
  const z = lang === 'zh'
  const theme = useTheme()
  const palette = scales[theme]
  const [metric, setMetric] = useState<Metric>('util')
  const [localRange, setRange] = useState(300)
  const range = externalRange ?? localRange
  const [zoom, setZoom] = useState<[number, number] | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [hidden, setHidden] = useState<number[]>([])
  const [width, setWidth] = useState(720)
  const [empty, setEmpty] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const chart = useRef<echarts.EChartsType | null>(null)
  const start = zoom?.[0] ?? sample.ts - range * 1000
  const end = zoom?.[1] ?? sample.ts
  const unit = metrics[metric][2]
  const reset = z ? '恢复时间范围' : 'Reset time range'

  useEffect(() => {
    const node = root.current
    if (!node) return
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
  }, [])

  useEffect(() => {
    if (zoom && (sample.ts < zoom[1] || sample.ts - range * 1000 > zoom[1])) setZoom(null)
  }, [zoom, sample.ts, range])

  useEffect(() => {
    if (!chart.current) return
    const data = buildSeries(sample, history, metric, start, end, width)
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
      const line = data[i]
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
    setEmpty(!series.some((s) => s.data.some((point) => point[1] != null)))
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
                p.axisDimension === 'x' ? clock(p.value) : String(+p.value.toFixed(2)),
            },
          },
          // Different series may have different extrema inside a single pixel.
          // Always read the original frame for all devices at the snapped time.
          formatter: (params: { axisValue: number; seriesName: string; marker?: string }[]) => {
            const ts = Number(params[0]?.axisValue)
            if (!Number.isFinite(ts)) return ''
            const frame = sample.ts === ts ? sample : history[nearestBefore(history, ts)]
            if (!frame || frame.ts !== ts || frame.host !== sample.host || !!frame.demo !== !!sample.demo)
              return clock(ts) + (z ? '  缺测' : '  No sample')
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
            const date = new Date(ts)
            const prefix = end - start >= 3600000 ? date.getMonth() + 1 + '/' + date.getDate() + ' ' : ''
            return [prefix + clock(ts) + '.' + String(date.getMilliseconds()).padStart(3, '0'), ...rows].join(
              '\n',
            )
          },
          textStyle: { color: ink('text'), fontSize: 12, lineHeight: 21 },
        },
        xAxis: {
          type: 'time',
          min: start,
          max: end,
          boundaryGap: [0, 0],
          splitNumber: Math.max(2, Math.floor(width / 120)),
          axisLabel: { ...axis, formatter: clock, hideOverlap: true },
          axisLine: { lineStyle: { color: light ? '#bccad2' : '#2a343e' } },
          axisTick: { show: false },
        },
        yAxis: {
          type: 'value',
          min: 0,
          max: unit === '%' ? 100 : undefined,
          interval: unit === '%' ? 25 : undefined,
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
  }, [sample, history, metric, start, end, width, hidden, unit, z, theme, palette])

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
    if (Math.abs(x - drag.x) < 8) return
    const to = timestamp(x)
    const a = Math.max(start, Math.floor(Math.min(drag.from, to)))
    const b = Math.min(end, Math.ceil(Math.max(drag.from, to)))
    if (b - a >= 1000) setZoom([a, b])
  }
  return (
    <div className={'vx-chart' + (expanded ? ' vx-expanded' : '')}>
      <div className="vx-tools">
        <select
          aria-label={z ? '指标' : 'Metric'}
          value={metric}
          onChange={(e) => setMetric(e.target.value as Metric)}
        >
          {(Object.keys(metrics) as Metric[]).map((m) => (
            <option key={m} value={m}>
              {m === 'util' && sample.gpus.every((g) => g.vendor === 'Ascend')
                ? 'AICore'
                : metrics[m][z ? 0 : 1]}{' '}
              · {metrics[m][2]}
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
          onClick={() => setZoom(null)}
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
        onDoubleClick={() => setZoom(null)}
      >
        <div ref={root} className="vx-chart-target" />
        {drag && (
          <div
            className="vx-brush"
            style={{ left: Math.min(drag.x, drag.to), width: Math.abs(drag.to - drag.x) }}
          />
        )}
        {empty && <Empty text={z ? '没有可显示的测量值' : 'No visible measurements'} />}
      </div>
      <div className="vx-foot">
        <span>
          {clock(start)} – {clock(end)}
        </span>
        <span>
          {z
            ? '拖选放大 · 双击复位 · 点击图例隐藏曲线'
            : 'Drag to zoom · Double-click to reset · Click legend to hide'}
        </span>
      </div>
    </div>
  )
}
