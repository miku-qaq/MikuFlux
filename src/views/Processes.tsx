import { useState } from 'react'
import { ArrowDown, ArrowUp, ChevronRight, Search, UserRound } from 'lucide-react'
import type { ViewProps } from '../types'
import { deviceName, display, elapsed, filterProcesses } from './metrics'
import { Device, Empty, Source } from './shared'

export default function Processes({ lang, sample, onFocus, selected }: ViewProps) {
  const z = lang === 'zh'
  const [search, setSearch] = useState('')
  const [gpu, setGPU] = useState('')
  const [user, setUser] = useState('')
  const [self, setSelf] = useState(false)
  const [descending, setDescending] = useState(true)
  const [open, setOpen] = useState('')
  if (!sample) return <Empty text={z ? '当前时间没有样本' : 'No sample at this time'} />
  const rows = filterProcesses(sample, { search, gpu, user, self, descending })
  const users = Array.from(
    new Set((sample.processes ?? []).map((p) => p.user).filter((u): u is string => !!u)),
  ).sort()
  const sort = z ? '按显存排序' : 'Sort by memory'
  const device = z ? '全部设备' : 'All devices'
  const owner = z ? '全部用户' : 'All users'
  const query = z ? '搜索 PID、用户、进程或命令' : 'Search PID, user, name or command'
  const mine = z ? '只看自己' : 'Only mine'
  return (
    <section className="vx-root">
      <div className="vx-header">
        <h2>
          {z ? '计算进程' : 'Compute processes'} <span>{sample.processes ? rows.length : '—'}</span>
        </h2>
        <Source sample={sample} />
      </div>
      <div className="vx-tools">
        <label className="vx-query">
          <Search size={15} />
          <input
            type="search"
            aria-label={query}
            placeholder={query}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <select aria-label={device} value={gpu} onChange={(e) => setGPU(e.target.value)}>
          <option value="">{device}</option>
          {sample.gpus.map((g) => (
            <option key={g.index} value={g.index}>
              {deviceName(g)}
            </option>
          ))}
          {gpu && !sample.gpus.some((g) => String(g.index) === gpu) && <option value={gpu}>#{gpu}</option>}
        </select>
        <select
          aria-label={owner}
          value={self ? (sample.user ?? '') : user}
          disabled={self}
          onChange={(e) => setUser(e.target.value)}
        >
          <option value="">{owner}</option>
          {users.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
          {user && !users.includes(user) && <option value={user}>{user}</option>}
          {self && sample.user && !users.includes(sample.user) && user !== sample.user && (
            <option value={sample.user}>{sample.user}</option>
          )}
        </select>
        <button
          type="button"
          className="vx-btn"
          aria-pressed={self}
          onClick={() => setSelf(!self)}
          title={sample.user ?? (z ? '采集用户未知' : 'Remote user unavailable')}
          disabled={!sample.user && !self}
        >
          <UserRound size={14} />
          {mine}
        </button>
      </div>
      <div className="vx-scroll">
        <table className="vx-table vx-procs">
          <thead>
            <tr>
              <th>PID</th>
              <th>{z ? '设备' : 'Device'}</th>
              <th>{z ? '用户' : 'User'}</th>
              <th>{z ? '进程名' : 'Process'}</th>
              <th aria-sort={descending ? 'descending' : 'ascending'}>
                <button
                  type="button"
                  title={sort}
                  aria-label={sort}
                  onClick={() => setDescending(!descending)}
                >
                  {z ? '显存' : 'Memory'} · MiB {descending ? <ArrowDown size={13} /> : <ArrowUp size={13} />}
                </button>
              </th>
              <th>{z ? '运行时长' : 'Elapsed'}</th>
              <th>{z ? '命令' : 'Command'}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const key = JSON.stringify([sample.host, p.pid, p.gpu])
              const active = key === open
              const card = sample.gpus.find((g) => g.index === p.gpu)
              return (
                <tr key={key} data-selected={p.gpu === selected}>
                  <td>{p.pid}</td>
                  <td>{card ? <Device gpu={card} lang={lang} onFocus={onFocus} /> : '#' + p.gpu}</td>
                  <td className="vx-copy">{p.user ?? '—'}</td>
                  <td className="vx-copy" title={p.name}>
                    {p.name}
                  </td>
                  <td>{display(p.memory, 1)}</td>
                  <td>{elapsed(p.elapsed)}</td>
                  <td>
                    {p.command ? (
                      <button
                        type="button"
                        className="vx-command"
                        aria-expanded={active}
                        onClick={() => setOpen(active ? '' : key)}
                      >
                        <ChevronRight size={13} />
                        <span>{p.command}</span>
                      </button>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {!rows.length && (
          <Empty
            text={
              sample.processes == null
                ? z
                  ? '进程采集不可用'
                  : 'Process list unavailable'
                : sample.processes.length
                  ? z
                    ? '没有符合条件的进程'
                    : 'No matching processes'
                  : z
                    ? '未发现计算进程'
                    : 'No compute processes detected'
            }
          />
        )}
      </div>
      <p className="vx-note">
        {z
          ? '按设备列出计算进程，同一 PID 可能出现在多张卡上。点击命令展开可见内容。'
          : 'One row per device and PID. Click a command to expand the available text.'}
      </p>
    </section>
  )
}
