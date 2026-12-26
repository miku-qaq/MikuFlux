import { ArrowUpRight, DatabaseZap } from 'lucide-react'
import type { GPU, Lang, Sample } from '../types'
import { clock, deviceName } from './metrics'
import './views.css'

export function Source({ sample }: { sample: Sample }) {
  return (
    <span className="vx-source" title={sample.note}>
      <span>{sample.source}</span>
      <time>{clock(sample.ts)}</time>
    </span>
  )
}
export function Empty({ text }: { text: string }) {
  return (
    <div className="vx-empty">
      <DatabaseZap size={20} strokeWidth={1.5} />
      {text}
    </div>
  )
}
export function Device({ gpu, lang, onFocus }: { gpu: GPU; lang: Lang; onFocus: (id: number) => void }) {
  return (
    <button
      type="button"
      className="vx-device"
      onClick={() => onFocus(gpu.index)}
      title={lang === 'zh' ? '在数字孪生中聚焦' : 'Focus in Digital Twin'}
    >
      {deviceName(gpu)}
      <ArrowUpRight size={13} />
    </button>
  )
}
