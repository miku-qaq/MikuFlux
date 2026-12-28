import {
  PanelLeft,
  Boxes,
  Box,
  Network,
  RefreshCw,
  Server,
  Cable,
  ChevronRight,
  Settings2,
  LayoutDashboard,
  Gauge,
  ListTree,
  History,
  Workflow,
  Bell,
} from 'lucide-react'
import { useEffect, useRef } from 'react'
import { native, send } from './desktop'
import { summary, fmt, online } from './model'
import { Icon, MiniBars, statusText } from './ui'
import type { Host, Lang } from './types'
export const nav = [
  ['overview', '总览', 'Overview', LayoutDashboard],
  ['twin', '数字孪生', 'Digital Twin', Box],
  ['gpu', 'GPU 监控', 'GPU Monitor', Gauge],
  ['process', '进程', 'Processes', ListTree],
  ['timeline', '时间线', 'Timeline', History],
  ['trace', '训练追踪', 'Training trace', Workflow],
  ['alerts', '告警', 'Alerts', Bell],
] as const
export type Page = (typeof nav)[number][0]

type Props = {
  lang: Lang
  demo: boolean
  name: string
  page: Page
  hosts: Host[]
  mini: boolean
  small: boolean
  alarmCount: number
  collapse: (v: boolean) => void
  navigate: (v: Page) => void
  pick: (host: string) => void
  mode: (demo: boolean) => void
  prefs: (open: boolean) => void
}
export default function Sidebar({
  lang,
  demo,
  name,
  page,
  hosts,
  mini,
  small,
  alarmCount,
  collapse,
  navigate,
  pick,
  mode,
  prefs,
}: Props) {
  const z = lang === 'zh',
    cluster = !name,
    active = hosts.filter(online).length,
    all = z ? '所有服务器' : 'All Servers'
  const chosen = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    chosen.current?.scrollIntoView({ block: 'nearest' })
  }, [name, hosts.length, mini])
  return (
    <aside className="sidebar">
      <div
        className="title-drag"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) send('drag')
        }}
      >
        {!native && (
          <div className="lights">
            <i />
            <i />
            <i />
          </div>
        )}
        <Icon icon={PanelLeft} label={z ? '切换侧栏' : 'Toggle sidebar'} onClick={() => collapse(!mini)} />
      </div>
      <div className="brand">
        <img src="./logo.svg" alt="MikuFlux" />
        <b>MikuFlux</b>
      </div>
      <nav>
        {nav.map(([k, zh, en, I]) => (
          <button
            aria-label={z ? zh : en}
            title={z ? zh : en}
            key={k}
            data-page={k}
            aria-current={page === k ? 'page' : undefined}
            className={page === k ? 'current' : ''}
            onClick={() => navigate(k)}
          >
            <I />
            <span>{z ? zh : en}</span>
            {k === 'alerts' && !demo && alarmCount > 0 && <small>{alarmCount}</small>}
          </button>
        ))}
      </nav>
      <div className="servers-title">
        <span>{z ? '服务器' : 'SERVERS'}</span>
        {!demo && (
          <Icon
            icon={RefreshCw}
            label={z ? '重新读取 ~/.ssh/config' : 'Reload SSH config'}
            onClick={() => send('ready')}
            size={13}
          />
        )}
      </div>
      <div className="server-list">
        <button className={'all ' + (cluster ? 'chosen' : '')} onClick={() => pick('')} title={all}>
          <Network size={16} />
          <span>{all}</span>
          <small>{hosts.length}</small>
        </button>
        {hosts.map((h) => {
          const s = summary(h.sample)
          return (
            <button
              key={h.name}
              ref={h.name === name ? chosen : undefined}
              className={'host ' + (h.name === name ? 'chosen' : '')}
              onClick={() => pick(h.name)}
              title={h.name + ' · ' + statusText(h.status, lang)}
            >
              <div>
                <Server size={16} />
                <b>{h.name}</b>
                <i className={'dot ' + h.status} />
              </div>
              {h.sample ? (
                <div>
                  <span>{s.count} GPU</span>
                  <span>
                    {s.idle ?? '—'} {z ? '空闲' : 'idle'}
                  </span>
                  <MiniBars s={h.sample} />
                  <strong>{fmt(s.util, '%')}</strong>
                </div>
              ) : (
                <div>
                  <span>{statusText(h.status, lang)}</span>
                </div>
              )}
            </button>
          )
        })}
      </div>
      <div className="side-bottom">
        <button
          title={
            demo
              ? z
                ? '切换到真实 SSH'
                : 'Switch to SSH'
              : z
                ? active
                  ? '断开连接并进入演示'
                  : '进入模拟演示'
                : active
                  ? 'Disconnect & enter DEMO'
                  : 'Enter DEMO'
          }
          className="mode"
          onClick={() => mode(!demo)}
        >
          {demo ? <Cable /> : <Boxes />}
          <span>
            {demo
              ? z
                ? '连接 SSH'
                : 'Connect SSH'
              : active
                ? z
                  ? '断开并演示'
                  : 'Disconnect & demo'
                : z
                  ? '模拟演示'
                  : 'Demo mode'}
          </span>
          <ChevronRight size={14} />
        </button>
        <button
          title={z ? '设置' : 'Settings'}
          data-prefs
          onClick={() => {
            if (small) collapse(true)
            prefs(true)
          }}
        >
          <Settings2 />
          <span>{z ? '设置' : 'Settings'}</span>
          <small>⌘ ,</small>
        </button>
      </div>
      <div className="foot">
        <i className={'dot ' + (active ? 'online' : 'offline')} />
        <span>{demo ? (z ? '模拟数据' : 'Simulation') : active + (z ? ' 台已连接' : ' online')}</span>
        <small>v0.12.0</small>
      </div>
    </aside>
  )
}
