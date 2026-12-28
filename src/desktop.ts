import type { Host, Sample } from './types'
import type { Page } from './Sidebar'
import { csv } from './model'
export interface TrainingResult {
  parameters: number
  width: number
  tokens: number
  losses: number[]
  traceEvents: unknown[]
}
export interface StreamMessage {
  type: 'traceStream'
  id: number
  host: string
  status: 'connecting' | 'waiting' | 'live' | 'reset' | 'error' | 'stopped'
  reason?: string
  events?: unknown[]
  dropped?: number
}
export interface Recording {
  start: number
  end: number
  count: number
}
export type Clip = Recording & { host: string }
export interface RecordingPage {
  type: 'recordings'
  host: string
  id: number
  windows: Recording[]
  more: boolean
}
export type MenuNavigation = {
  type: 'navigate'
  page: Page | 'recordings'
  host?: string
}
export type Event =
  | MenuNavigation
  | RecordingPage
  | StreamMessage
  | { type: 'training'; id: number; result: TrainingResult }
  | { type: 'recent'; host: string; ts: number }
  | { type: 'aliases'; aliases: string[]; remembered?: string[]; autoReconnect?: boolean }
  | {
      type: 'status'
      host: string
      status: Host['status']
      error?: string
      reason?: string
      retrying?: boolean
    }
  | { type: 'sample'; sample: Sample }
  | { type: 'history'; id: number; host: string; lines?: string[]; done?: boolean; failed?: boolean }
  | { type: 'permission' | 'visible'; value: boolean }
  | { type: 'settings' }
  | { type: 'warning'; message: string }
declare global {
  interface Window {
    webkit?: { messageHandlers?: { desktop?: { postMessage: (data: unknown) => void } } }
    receive?: (event: Event) => void
  }
}
const bridge = window.webkit?.messageHandlers?.desktop
export const native = !!bridge
export function send(type: string, payload: Record<string, unknown> = {}) {
  bridge?.postMessage({ type, ...payload })
}
export function exportSamples(rows: Sample[], format: 'csv' | 'json') {
  const safe = rows.map((s) => ({
    ...s,
    processes: s.processes?.map((p) => ({ ...p, command: null, observation: undefined })) ?? null,
  }))
  const text = format === 'csv' ? csv(safe) : JSON.stringify(safe)
  if (native) send('save', { format, text, demo: rows[0]?.demo === true })
  else {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(
      new Blob([text], { type: format === 'csv' ? 'text/csv' : 'application/json' }),
    )
    a.download = 'MikuFlux-DEMO.' + format
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
}
