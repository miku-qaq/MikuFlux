import { Component, type ReactNode, type ButtonHTMLAttributes } from 'react'
import { ChevronDown, type LucideIcon } from 'lucide-react'
import type { Host, Lang, Sample } from './types'
import { fmt, summary, stamp } from './model'

export const statusText = (s: Host['status'], lang: Lang) =>
  lang === 'en'
    ? {
        offline: 'Offline',
        online: 'Online',
        connecting: 'Connecting',
        error: 'Disconnected',
        stale: 'Stale',
      }[s]
    : { offline: '未连接', online: '在线', connecting: '连接中', error: '已断连', stale: '数据过期' }[s]
export function canConnect(h: Host) {
  return h.status === 'offline' || (h.status === 'error' && !h.retrying)
}
export function connectionLabel(h: Host, lang: Lang) {
  const z = lang === 'zh'
  if (h.status === 'connecting') return z ? '取消' : 'Cancel'
  if (h.status === 'error') return h.retrying ? (z ? '停止重连' : 'Stop retrying') : z ? '重试' : 'Retry'
  return h.status === 'offline' ? (z ? '连接' : 'Connect') : z ? '断开' : 'Disconnect'
}
export function Icon({
  icon: I,
  label,
  active,
  size = 16,
  ...props
}: {
  icon: LucideIcon
  label: string
  active?: boolean
  size?: number
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={'icon ' + (active ? 'is-on ' : '') + (props.className ?? '')}
      title={label}
      aria-label={label}
      {...props}
    >
      <I size={size} />
    </button>
  )
}
export function Select({
  value,
  items,
  onChange,
  label,
  children,
  cls = '',
}: {
  value: string | number
  items: readonly (readonly [string | number, string])[]
  onChange: (v: string) => void
  label: string
  children?: ReactNode
  cls?: string
}) {
  return (
    <label className={'pick ' + cls} title={label}>
      {children}
      <span>{items.find((i) => i[0] === value)?.[1]}</span>
      <ChevronDown size={12} />
      <select value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
        {items.map(([v, t]) => (
          <option value={v} key={v}>
            {t}
          </option>
        ))}
      </select>
    </label>
  )
}
export function Toggle({
  value,
  onChange,
  label,
}: {
  value: boolean
  onChange: (v: boolean) => void
  label: string
}) {
  return (
    <button
      role="switch"
      aria-checked={value}
      aria-label={label}
      className="toggle"
      onClick={() => onChange(!value)}
    >
      <i />
    </button>
  )
}
export function Meter({ value, color = 'var(--teal)' }: { value: number | null; color?: string }) {
  return (
    <div className="meter">
      <i style={{ width: Math.min(100, Math.max(value ?? 0, 0)) + '%', background: color }} />
    </div>
  )
}
export function MiniBars({ s }: { s?: Sample }) {
  return (
    <div className="minibars">
      {s?.gpus.slice(0, 12).map((g) => (
        <span key={g.index}>
          <i style={{ height: (g.util ?? 0) + '%' }} />
        </span>
      ))}
    </div>
  )
}
export function HostMetrics({ h, lang }: { h: Host; lang: Lang }) {
  const s = summary(h.sample)
  return (
    <div className="host-metrics">
      <MiniBars s={h.sample} />
      <strong>{fmt(s.util, '%')}</strong>
      <span>{s.count} GPU</span>
      <span>
        {s.idle ?? '—'} {lang === 'zh' ? '空闲' : 'idle'}
      </span>
    </div>
  )
}
export class Guard extends Component<{ children: ReactNode; label: string }, { err?: string }> {
  state: { err?: string } = {}
  static getDerivedStateFromError(err: Error) {
    return { err: err.message }
  }
  render() {
    return this.state.err ? (
      <div className="empty">
        <div>{this.state.err}</div>
        <button className="pill" onClick={() => this.setState({ err: undefined })}>
          {this.props.label}
        </button>
      </div>
    ) : (
      this.props.children
    )
  }
}
export function SourceLine({ s, lang }: { s: Sample; lang: Lang }) {
  return (
    <div className="source-line" title={s.note ?? (lang === 'zh' ? '本机接收时间' : 'Local receipt time')}>
      <span>
        {s.demo ? 'Simulated' : 'Measured'} · {s.source}
      </span>
      <time>{stamp(s.ts)}</time>
    </div>
  )
}
