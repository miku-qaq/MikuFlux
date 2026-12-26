import { useEffect, useRef, useState } from 'react'
import { Archive, ChevronLeft, ChevronRight, Clock3, Eye, Play, RefreshCw, Server, X } from 'lucide-react'
import { send, type Clip, type RecordingPage } from '../desktop'
import type { Host, Lang } from '../types'
import { stamp } from '../model'
import { Icon, Select } from '../ui'
import './recording-library.css'

let request = 0
const localDay = (ts: number) => {
  const d = new Date(ts)
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
}

interface Props {
  hosts: Host[]
  name: string
  lang: Lang
  hours: number
  open: (clip: Clip, play: boolean) => void
  dismiss: () => void
}

export default function RecordingLibrary({ hosts, name, lang, hours, open, dismiss }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const z = lang === 'zh'
  const [host, pick] = useState(name || hosts[0]?.name || '')
  const [day, choose] = useState('')
  const [cursors, page] = useState<number[]>([])
  const [refresh, reload] = useState(0)
  const [result, set] = useState<RecordingPage | 'failed'>()
  const through = cursors.at(-1) ?? (day ? new Date(day + 'T23:59:59.999').getTime() : undefined)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    const id = ++request
    set(undefined)
    const timeout = window.setTimeout(() => set('failed'), 10000)
    const receive = (e: Event) => {
      const data = (e as CustomEvent<RecordingPage>).detail
      if (data.host !== host || data.id !== id) return
      clearTimeout(timeout)
      set(data)
      dialog.current?.querySelector('.rl-rows')?.scrollTo(0, 0)
    }
    window.addEventListener('mf-recordings', receive)
    send('recordings', { host, id, hours, ...(through != null ? { through } : {}) })
    return () => {
      window.removeEventListener('mf-recordings', receive)
      clearTimeout(timeout)
    }
  }, [host, through, hours, refresh])
  const data = result && result !== 'failed' ? result : undefined
  const now = Date.now()
  return (
    <dialog
      className="rl"
      ref={dialog}
      aria-labelledby="rl-title"
      onCancel={dismiss}
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss()
      }}
    >
      <div className="rl-shell">
        <header>
          <Archive size={18} />
          <b id="rl-title">{z ? '本地记录' : 'Recordings'}</b>
          <span className="spacer" />
          <Icon
            icon={RefreshCw}
            label={z ? '刷新记录' : 'Refresh recordings'}
            onClick={() => {
              page([])
              reload((n) => n + 1)
            }}
          />
          <Icon icon={X} label={z ? '关闭' : 'Close'} onClick={dismiss} />
        </header>
        <div className="rl-controls">
          <Select
            items={hosts.map((h) => [h.name, h.name] as const)}
            label={z ? '记录来源' : 'Recorded host'}
            value={host}
            onChange={(n) => {
              pick(n)
              page([])
            }}
          >
            <Server size={14} />
          </Select>
          <span className="spacer" />
          <label>
            {z ? '截至' : 'Through'}
            <input
              type="date"
              value={day}
              min={localDay(now - hours * 3600000)}
              max={localDay(now)}
              onChange={(e) => {
                choose(e.target.value)
                page([])
              }}
            />
          </label>
          {day && (
            <button
              onClick={() => {
                choose('')
                page([])
              }}
            >
              {z ? '最新' : 'Latest'}
            </button>
          )}
        </div>
        <div className="rl-rows" aria-live="polite">
          {!data?.windows.length ? (
            <div className="rl-empty">
              <Clock3 size={26} />
              {result === 'failed'
                ? z
                  ? '读取超时，点击刷新重试'
                  : 'Timed out. Refresh to retry.'
                : !result
                  ? z
                    ? '正在读取本地索引…'
                    : 'Reading local index…'
                  : z
                    ? '所选范围内没有记录'
                    : 'No recordings in this range'}
            </div>
          ) : (
            data.windows.map((row, i) => {
              const date = localDay(row.end)
              const seconds = Math.floor((row.end - row.start) / 1000)
              const title =
                stamp(row.start) + ' – ' + (localDay(row.start) !== date ? date + ' ' : '') + stamp(row.end)
              const watch = (play: boolean) => open({ ...row, host }, play)
              return (
                <div key={row.end}>
                  {(!i || localDay(data.windows[i - 1].end) !== date) && <h3>{date}</h3>}
                  <div className="rl-row">
                    <button
                      className="rl-inspect"
                      onClick={() => watch(false)}
                      title={z ? '定位最后一帧' : 'Inspect last sample'}
                    >
                      <Clock3 size={15} />
                      <span>
                        {localDay(row.start) !== date ? localDay(row.start) + ' ' : ''}
                        {title}
                      </span>
                      <small>
                        {row.count} {z ? '帧' : 'samples'} · {Math.floor(seconds / 60)}m {seconds % 60}s
                      </small>
                    </button>
                    <Icon icon={Eye} label={z ? '查看末帧' : 'Inspect end'} onClick={() => watch(false)} />
                    <button className="rl-play" onClick={() => watch(row.count > 1)}>
                      <Play size={13} />
                      {row.count > 1 ? (z ? '回放' : 'Replay') : z ? '查看' : 'View'}
                    </button>
                  </div>
                </div>
              )
            })
          )}
        </div>
        <footer>
          <span>
            {z
              ? '仅在本机读取。间隔超过 30 秒时分段，每段最多 15 分钟或 900 帧。'
              : 'Local only. Split at gaps over 30 s, 15 min or 900 samples.'}
          </span>
          <Icon
            icon={ChevronLeft}
            label={z ? '较新记录' : 'Newer'}
            disabled={!cursors.length}
            onClick={() => page((c) => c.slice(0, -1))}
          />
          <b>{cursors.length + 1}</b>
          <Icon
            icon={ChevronRight}
            label={z ? '更早记录' : 'Older'}
            disabled={!data?.more || !data.windows.length}
            onClick={() => data && page((c) => [...c, data.windows.at(-1)!.start - 1])}
          />
        </footer>
      </div>
    </dialog>
  )
}
