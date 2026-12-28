import { useEffect, useMemo, useRef, useState } from 'react'
import { demoSample, servers, type Scenario } from './demo'
import { message, Watcher, type Alarm, type Rules } from './alerts'
import { send, type Event, type Clip, type MenuNavigation } from './desktop'
import { append, merge, nearestBefore } from './model'
import { ConnectionQueue, type ConnectionMode } from './connectionQueue'
import type { ConnectionControls } from './ConnectionControls'
import type { Lang, Host, Sample } from './types'

interface Options {
  demo: boolean
  count: number
  scenario: Scenario
  interval: number
  jobHints: boolean
  lang: Lang
  host: string
  archiveEnd?: number
  clip?: Clip
  hours: number
  onBatch: () => void
  recent: (host: string, ts: number) => void
  range: number
  rules: Rules
  settings: () => void
  navigate: (event: MenuNavigation) => void
  warn: (s: string) => void
}
interface Session extends Host {
  rows: Sample[]
}
type Fleet = Record<string, Session>
function initDemo(o: Options) {
  const end = Date.now()
  const result: Fleet = Object.create(null)
  for (const [i, name] of servers.entries()) {
    const rows = []
    for (let k = Math.floor(300 / o.interval); k >= 0; k--)
      rows.push(demoSample(name, [o.count, 8, 2][i], o.scenario, end - k * 1000 * o.interval, o.interval))
    result[name] = { name, sample: rows.at(-1), status: 'online', rows }
  }
  return result
}
export function useSources(options: Options) {
  const { demo, scenario, count, interval, range, host, archiveEnd, clip } = options
  const historySpan = clip ? clip.end - clip.start : range * 1000
  const opts = useRef(options)
  opts.current = options
  const [mock, setMock] = useState<Fleet>(() => (demo ? initDemo(options) : {}))
  const [fleet, setFleet] = useState<Fleet>({})
  const [alarms, setAlarms] = useState<Alarm[]>([])
  const [visible, setVisible] = useState(true)
  const [archive, setArchive] = useState<{ clip: Clip; rows: Sample[] }>()
  const [loading, setLoading] = useState(false)
  const watchers = useRef(new Map<string, Watcher>())
  const pending = useRef<{ id: number; rows: Sample[]; clip?: Clip }>({ id: 0, rows: [] })
  const [plan] = useState(() => new ConnectionQueue())
  const [summary, setSummary] = useState(() => plan.state())

  function transition(names: string[], status: 'offline' | 'connecting') {
    if (!names.length) return
    setFleet((old) => {
      const next = { ...old }
      for (const name of names) {
        if (!Object.hasOwn(old, name)) continue
        next[name] = {
          ...old[name],
          status,
          error: undefined,
          reason: undefined,
          retrying: false,
          sample: undefined,
        }
      }
      return next
    })
  }

  function request(name: string) {
    watchers.current.delete(name)
    const { interval, jobHints } = opts.current
    send('connect', { host: name, interval, jobHints })
  }

  function pump() {
    if (!opts.current.demo) for (const name of plan.take()) request(name)
    setSummary(plan.state())
  }

  function batch(mode: ConnectionMode) {
    if (opts.current.demo) return false
    const names = plan.begin(mode)
    if (!names.length) return false
    opts.current.onBatch()
    transition(names, 'connecting')
    pump()
    return true
  }

  function cancel() {
    const { started, queued } = plan.cancel()
    for (const host of started) {
      watchers.current.delete(host)
      send('disconnect', { host, preserveMemory: plan.remembers(host) })
    }
    transition([...started, ...queued], 'offline')
    setSummary(plan.state())
  }

  function connect(name: string, on = true) {
    if (on) {
      if (opts.current.demo || !plan.manual(name)) return
      request(name)
    } else {
      watchers.current.delete(name)
      const saved = plan.remembers(name)
      if (plan.stop(name)) send('disconnect', { host: name })
      else if (saved) send('forgetHost', { host: name })
    }
    transition([name], on ? 'connecting' : 'offline')
    pump()
  }

  const connections: ConnectionControls = {
    ...summary,
    start: batch,
    cancel,
    forget(host) {
      if (plan.forget(host)) transition([host], 'offline')
      send('forgetHost', { host })
      setSummary(plan.state())
    },
    setAutoReconnect(enabled) {
      plan.autoReconnect = enabled
      send('autoReconnect', { enabled })
      setSummary(plan.state())
    },
  }

  useEffect(() => {
    if (!demo) return
    cancel()
    for (const name of plan.requested) connect(name, false)
    setMock(initDemo(opts.current))
    const id = setInterval(() => {
      const now = Date.now()
      setMock((old) =>
        Object.fromEntries(
          Object.entries(old).map(([name, h], i) => {
            const sample = demoSample(name, [count, 8, 2][i], scenario, now, interval)
            return [
              name,
              { ...h, sample, rows: append(h.rows, sample, Math.max(900000, opts.current.range * 1000)) },
            ]
          }),
        ),
      )
    }, interval * 1000)
    return () => clearInterval(id)
  }, [demo, scenario, count, interval])
  useEffect(() => {
    if (demo) return
    const active = [...plan.requested]
    for (const name of active) request(name)
    transition(active, 'connecting')
  }, [interval, options.jobHints])
  useEffect(() => {
    let active = true
    function update(name: string, fn: (h: Session) => Partial<Session>) {
      setFleet((old) =>
        Object.hasOwn(old, name) ? { ...old, [name]: { ...old[name], ...fn(old[name]) } } : old,
      )
    }
    function alerts(list: Alarm[]) {
      const { rules, lang } = opts.current
      if (list.length) setAlarms((old) => [...list, ...old].slice(0, 300))
      if (rules.notify) for (const a of list) send('notify', { host: a.host, body: message(a, lang) })
    }
    window.receive = (e: Event) => {
      if (!active) return
      const o = opts.current
      switch (e.type) {
        case 'recordings':
          if (!o.demo) window.dispatchEvent(new CustomEvent('mf-recordings', { detail: e }))
          break
        case 'traceStream':
          window.dispatchEvent(new CustomEvent('mf-stream', { detail: e }))
          break
        case 'training':
          window.dispatchEvent(new CustomEvent('mf-training', { detail: e }))
          break
        case 'recent':
          if (!o.demo && plan.initialized && !plan.requested.size) o.recent(e.host, e.ts)
          break
        case 'aliases': {
          const first = !plan.initialized
          plan.configure(e.aliases, e.remembered, e.autoReconnect)
          const names = [...new Set([...e.aliases, ...plan.requested])]
          setFleet((old) =>
            Object.fromEntries(
              names.map((name) => [
                name,
                Object.hasOwn(old, name) ? old[name] : { name, status: 'offline', rows: [] },
              ]),
            ),
          )
          // Decide startup once, before asking for offline history. Config
          // refresh and a return from DEMO must never start a new session.
          if (first && !o.demo) {
            if (plan.autoReconnect && batch('restore')) break
            send('recent', { hours: o.hours })
          }
          setSummary(plan.state())
          break
        }
        case 'sample': {
          const s = e.sample
          if (!plan.requested.has(s.host) || o.demo) return
          if (plan.sample(s.host)) pump()
          const w = watchers.current.get(s.host) ?? new Watcher()
          watchers.current.set(s.host, w)
          alerts(w.sample(s, o.rules))
          update(s.host, (h) => ({
            status: 'online',
            sample: s,
            error: undefined,
            reason: undefined,
            rows: append(h.rows, s, s.host === o.host && !o.clip ? Math.max(900000, o.range * 1000) : 900000),
          }))
          break
        }
        case 'status':
          // Ignore delayed disconnects after a reconnect, and late callbacks after stopping.
          const requested = plan.requested.has(e.host)
          if (e.status === 'offline' ? requested : !requested) return
          if (e.status === 'error') {
            plan.failed(e.host, e.retrying !== false)
            pump()
            alerts(watchers.current.get(e.host)?.lost(e.host, Date.now(), o.rules) ?? [])
          }
          update(e.host, (h) => ({
            status: e.status,
            error: e.error,
            reason: e.reason,
            retrying: e.retrying,
            sample: e.status === 'online' ? h.sample : undefined,
          }))
          break
        case 'history':
          if (e.id !== pending.current.id || o.demo || o.host !== e.host || pending.current.clip !== o.clip)
            return
          if (e.failed) {
            pending.current = { id: e.id + 1, rows: [] }
            setLoading(false)
            o.warn(
              o.lang === 'zh'
                ? '历史读取中断，已丢弃未完成的数据。请重新选择时间区间。'
                : 'History interrupted. Incomplete data discarded. Select the range again.',
            )
            return
          }
          if (e.lines) {
            for (const line of e.lines) {
              // A damaged local database row must not suppress the rest of a recording.
              try {
                const row = JSON.parse(line) as Sample
                if (
                  row?.host !== e.host ||
                  row.demo ||
                  !Number.isSafeInteger(row.ts) ||
                  !Array.isArray(row.gpus)
                )
                  continue
                if (o.clip && (row.ts < o.clip.start || row.ts > o.clip.end)) continue
                pending.current.rows.push(row)
              } catch {
                continue
              }
            }
          }
          if (e.done) {
            const rows = pending.current.rows
            pending.current = { id: e.id + 1, rows: [] }
            if (o.clip) {
              // Live samples can continue to arrive without trimming or extending an open clip.
              setArchive({ clip: o.clip, rows: merge([], rows, o.clip.start) })
            } else {
              update(e.host, (h) => ({
                rows: merge(h.rows, rows, (o.archiveEnd ?? Date.now()) - Math.max(900000, o.range * 1000)),
              }))
            }
            setLoading(false)
          }
          break
        case 'visible':
          setVisible(e.value)
          break
        case 'warning':
          o.warn(e.message)
          setLoading(false)
          break
        case 'settings':
          o.settings()
          break
        case 'navigate':
          o.navigate(e)
          break
        case 'permission':
          if (!e.value) o.warn(o.lang === 'zh' ? '系统通知权限未开启' : 'Notifications are disabled in macOS')
          break
      }
    }
    send('ready')
    const tick = setInterval(() => {
      if (!plan.requested.size) return
      const now = Date.now()
      setFleet((old) => {
        let next = old
        for (const h of Object.values(old)) {
          if (
            h.status === 'online' &&
            h.sample &&
            now - h.sample.ts > Math.max(4500, h.sample.interval * 3000)
          ) {
            next = { ...next, [h.name]: { ...h, status: 'stale', sample: undefined } }
          }
        }
        return next
      })
    }, 1000)
    return () => {
      active = false
      delete window.receive
      clearInterval(tick)
    }
  }, [])
  useEffect(() => {
    pending.current = { id: pending.current.id + 1, rows: [], clip }
    setArchive(undefined)
    // A 24-hour view belongs to the focused host only. Retain the normal
    // live buffer elsewhere, including previously inspected offline hosts.
    setFleet((old) => {
      let next = old
      for (const h of Object.values(old)) {
        if (h.name === host && !clip && !demo) continue
        const last = h.rows.at(-1)
        if (!last) continue
        const cut = nearestBefore(h.rows, last.ts - 900000)
        if (cut < 0) continue
        if (next === old) next = { ...old }
        next[h.name] = { ...h, rows: h.rows.slice(cut + 1) }
      }
      return next
    })
    if (!host || demo) {
      send('cancelHistory')
      setLoading(false)
      return
    }
    const end = archiveEnd ?? Date.now()
    setLoading(true)
    send('history', { host, start: end - historySpan, end, id: pending.current.id })
  }, [historySpan, host, demo, archiveEnd, clip])
  const source = demo ? mock : fleet
  const hosts = useMemo(() => Object.values(source), [source])
  return {
    hosts,
    alarms,
    archive: clip && archive?.clip === clip ? archive.rows : undefined,
    visible,
    loading,
    connect,
    connections,
    clear: () => setAlarms([]),
  }
}
