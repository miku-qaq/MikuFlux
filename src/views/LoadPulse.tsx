import { useMemo, useState, type MouseEvent } from 'react'
import { AudioLines, CornerDownLeft } from 'lucide-react'
import type { GPU, Lang, Num, Sample } from '../types'
import { clock, timeLabel } from './metrics'
import { loadPulse, pulseHit, pulseKeys, pulseWindow, type PulseKey, type PulsePoint } from './pulse'
import './load-pulse.css'

interface Props {
  sample: Sample
  gpu: GPU
  history: Sample[]
  lang: Lang
  onSeek: (time: number) => void
}

function reading(value: Num, rate: boolean) {
  if (value == null) return ['—', '']
  const giga = rate && value >= 1000
  const n = giga ? value / 1000 : value
  const amount = n > 0 && n < 0.01 ? '<0.01' : String(+n.toFixed(n < 1 ? 2 : 1))
  return [amount, rate ? (giga ? 'GB/s' : 'MB/s') : '%']
}

// Keep a tiny inset for a lone sample at either boundary. The cursor, bars
// and hit tests use the same transform on all four tracks.
const x = (ts: number, start: number) => 2 + (116 * (ts - start)) / pulseWindow
const y = (n: number, scale: number) => 20 - (17 * n) / (scale || 1)
function offset(e: MouseEvent<SVGSVGElement>) {
  const rect = e.currentTarget.getBoundingClientRect()
  const ratio = ((120 * (e.clientX - rect.left)) / rect.width - 2) / 116
  return Math.max(0, Math.min(1, ratio)) * pulseWindow
}

function marks(points: PulsePoint[], key: PulseKey, start: number, scale: number) {
  let bars = ''
  let zeros = ''
  for (const { ts, values } of points) {
    const value = values[key]
    if (value == null) continue
    const base = 'M' + x(ts, start).toFixed(2) + ' 20'
    if (value === 0) zeros += base + 'h0'
    else bars += base + 'V' + y(value, scale).toFixed(2)
  }
  return { bars, zeros }
}

export default function LoadPulse({ sample, gpu, history, lang, onSeek }: Props) {
  const z = lang === 'zh'
  const { start, end, points, peaks, busMax } = useMemo(
    () => loadPulse(history, sample, gpu),
    [history, sample, gpu],
  )
  const paths = useMemo(
    () => pulseKeys.map((k, i) => marks(points, k, start, i < 2 ? 100 : busMax)),
    [points, start, busMax],
  )
  const [highlight, setHighlight] = useState<PulseKey>()
  // Keep the probe under the pointer as the live window advances. Its label
  // and click destination must always refer to the same observed frame.
  const [preview, setPreview] = useState<number>()
  const hovering = preview !== undefined
  const point = hovering ? pulseHit(points, start + preview) : undefined
  const cursor = hovering ? point?.ts : highlight && peaks[highlight]?.ts
  const labels = [
    gpu.vendor === 'Ascend' ? 'AICore' : z ? 'GPU 忙碌' : 'GPU busy',
    z ? '显存活动' : 'Mem I/O',
    'PCIe RX',
    'PCIe TX',
  ]
  const hint = z
    ? '每条短线为一次采样，空白为缺测。忙碌和显存活动按 0–100%，PCIe 收发共用窗口内的最大速率。点击读数定位最近一次峰值。'
    : 'One mark per sample. Gaps are missing. Busy and memory use 0–100%. PCIe RX and TX share a scale. Click a value to seek its latest peak.'
  return (
    <section className="load-pulse">
      <h4 title={hint}>
        <AudioLines />
        {z ? '负载脉冲' : 'Load pulse'}
        <span>60 s</span>
        <small>
          {hovering ? (z ? '采样值' : 'Sample') : z ? '定位峰值' : 'Jump to peak'}
          <CornerDownLeft />
        </small>
      </h4>
      <div className="lp-tracks">
        {pulseKeys.map((key, i) => {
          const peak = peaks[key]
          const rate = i >= 2
          const value = hovering ? (point?.values[key] ?? null) : (peak?.value ?? null)
          const [amount, unit] = reading(value, rate)
          const title = peak
            ? labels[i] +
              (z ? ' · 定位峰值 ' : ' · Seek peak ') +
              reading(peak.value, rate).join(' ') +
              ' · ' +
              timeLabel(peak.ts, end, true)
            : labels[i] + (z ? ' · 缺测' : ' · No samples')
          return (
            <div key={key} className="lp-track" data-metric={key}>
              <span>{labels[i]}</span>
              <svg
                viewBox="0 0 120 23"
                preserveAspectRatio="none"
                aria-hidden
                onPointerMove={(e) => setPreview(offset(e))}
                onPointerLeave={() => setPreview(undefined)}
                onClick={(e) => {
                  const hit = pulseHit(points, start + offset(e))
                  if (hit && hit.values[key] != null) {
                    setPreview(undefined)
                    onSeek(hit.ts)
                  }
                }}
              >
                <path d="M2 0V23M31 0V23M60 0V23M89 0V23M118 0V23" stroke="var(--line)" />
                <path d={paths[i].zeros} className="lp-zero" />
                <path d={paths[i].bars} className="lp-bar" />
                {cursor != null && <path d={'M' + x(cursor, start) + ' 0V23'} stroke="var(--crosshair)" />}
                {value != null && (hovering || value > 0 || highlight === key) && (
                  <circle
                    cx={x(hovering ? point!.ts : peak!.ts, start)}
                    cy={y(value, rate ? busMax : 100)}
                    r="2"
                  />
                )}
              </svg>
              <button
                type="button"
                title={title}
                aria-label={title}
                disabled={!peak}
                onPointerEnter={() => setHighlight(key)}
                onPointerLeave={() => setHighlight(undefined)}
                onFocus={() => setHighlight(key)}
                onBlur={() => setHighlight(undefined)}
                onClick={() => peak && onSeek(peak.ts)}
              >
                {amount}
                {unit && <span>{unit}</span>}
              </button>
            </div>
          )
        })}
      </div>
      <footer>
        <time>{clock(start)}</time>
        <i />
        {cursor != null ? (
          <time>{timeLabel(cursor, end, true)}</time>
        ) : hovering ? (
          <span>{z ? '缺测' : 'No sample'}</span>
        ) : null}
        <i />
        <time>{clock(end)}</time>
      </footer>
    </section>
  )
}
