import { Fragment, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronRight, Search, UserRound, X } from 'lucide-react'
import type { Lang, Proc, Sample, ViewProps } from '../types'
import { calendarDay, deviceName, display, elapsed, filterProcesses, processSummary } from './metrics'
import { Device, Empty, Source } from './shared'
import './Processes.css'

// Each row is a PID/device allocation. Count PIDs only once, and never turn an
// unreported allocation into zero or present a partial sum as the total.
function Allocation({ rows, lang }: { rows: Proc[]; lang: Lang }) {
  const z = lang === 'zh'
  const summary = processSummary(rows)
  return (
    <div className="vp-count">
      <span>
        <b>{summary.pids}</b> PID
      </span>
      <span>
        <b>{summary.devices}</b> {z ? '台设备' : 'devices'}
      </span>
      <span>
        {z ? '已知显存' : 'Reported memory'}{' '}
        <b>
          {display(summary.memory, 1)}
          {summary.memory != null && ' MiB'}
        </b>
      </span>
      {summary.missing > 0 && (
        <span className="vp-missing">
          {z ? summary.missing + ' 项显存未知' : summary.missing + ' memory values missing'}
        </span>
      )}
    </div>
  )
}

function ProcessDetail({
  sample,
  proc,
  lang,
  onFocus,
}: {
  sample: Sample
  proc: Proc
  lang: Lang
  onFocus: (id: number) => void
}) {
  const z = lang === 'zh'
  const allocations = sample.processes?.filter((p) => p.pid === proc.pid) ?? []
  return (
    <tr className="vp-detail">
      <td colSpan={7}>
        <div className="vp-head">
          <strong>
            PID {proc.pid} · {proc.name}
          </strong>
          <span>{proc.user || (z ? '用户未知' : 'Unknown user')}</span>
          {proc.framework && (
            <span
              title={
                z ? '根据线程名识别，无法确认训练阶段' : 'Identified by thread name. Training phase unknown.'
              }
            >
              {proc.framework === 'pytorch-autograd' ? 'PyTorch · Autograd' : 'PyTorch'} ·{' '}
              {z ? '线程标记' : 'thread marker'}
            </span>
          )}
        </div>
        <div className="vp-allocations">
          <span>{z ? '此 PID 的全部设备' : 'All devices for this PID'}</span>
          {allocations.map((p) => {
            const card = sample.gpus.find((g) => g.index === p.gpu)
            return (
              <span key={p.gpu}>
                {card ? <Device gpu={card} lang={lang} onFocus={onFocus} /> : '#' + p.gpu}
                {display(p.memory, 1)}
                {p.memory != null && ' MiB'}
              </span>
            )
          })}
        </div>
        <code>{proc.command || (z ? '命令不可见' : 'Command unavailable')}</code>
      </td>
    </tr>
  )
}

export default function Processes({ lang, sample, onFocus, selected }: ViewProps) {
  const z = lang === 'zh'
  const [search, setSearch] = useState('')
  const [gpu, setGPU] = useState('')
  const [user, setUser] = useState<string | null>('')
  const [self, setSelf] = useState(false)
  const [descending, setDescending] = useState(true)
  const [open, setOpen] = useState('')
  if (!sample) return <Empty text={z ? '当前时间没有样本' : 'No sample at this time'} />
  const rows = filterProcesses(sample, { search, gpu, user, self, descending })
  const activeUser = self ? sample.user : user
  const users = new Set((sample.processes ?? []).map((p) => p.user || null))
  if (activeUser !== '') users.add(activeUser)
  const owners = [...users].filter((u): u is string => !!u).sort()
  const sort = z ? '按显存排序' : 'Sort by memory'
  const device = z ? '全部设备' : 'All devices'
  const owner = z ? '全部用户' : 'All users'
  const query = z ? '搜索 PID、用户、进程或命令' : 'Search PID, user, name or command'
  const mine = z ? '只看自己' : 'Only mine'
  const filtered = !!(search || gpu || self || user !== '')
  function reset() {
    setSearch('')
    setGPU('')
    setSelf(false)
    setUser('')
    setOpen('')
  }
  return (
    <section className="vx-root vx-processes">
      <div className="vx-header">
        <h2>{z ? '计算进程' : 'Compute processes'}</h2>
        <div className="vx-source">
          <time>{calendarDay(sample.ts)}</time>
          <Source sample={sample} />
        </div>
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
          value={activeUser ?? ':'}
          disabled={self}
          onChange={(e) => setUser(e.target.value === ':' ? null : e.target.value)}
        >
          <option value="">{owner}</option>
          {owners.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
          {users.has(null) && (
            <option value=":">
              {self ? (z ? '采集用户未知' : 'Remote user unavailable') : z ? '用户未知' : 'Unknown user'}
            </option>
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
      {(sample.processes != null || filtered) && (
        <div className="vp-summary">
          {sample.processes != null && (
            <>
              <Allocation rows={rows} lang={lang} />
              <span>
                {z ? '设备记录' : 'Allocations'} {rows.length} / {sample.processes.length}
              </span>
            </>
          )}
          {filtered && (
            <button type="button" className="vp-clear" onClick={reset}>
              <X size={13} />
              {z ? '清空筛选' : 'Clear filters'}
            </button>
          )}
        </div>
      )}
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
              const key = JSON.stringify([sample.host, p.pid, p.gpu, p.user, p.name])
              const active = key === open
              const toggle = () => setOpen(active ? '' : key)
              const card = sample.gpus.find((g) => g.index === p.gpu)
              return (
                <Fragment key={key}>
                  <tr data-selected={active || p.gpu === selected}>
                    <td>
                      <button
                        type="button"
                        className="vp-pid"
                        aria-expanded={active}
                        title={
                          z ? '查看此 PID 的全部设备和命令' : 'Show all devices and command for this PID'
                        }
                        onClick={toggle}
                      >
                        <ChevronRight size={13} />
                        {p.pid}
                      </button>
                    </td>
                    <td>{card ? <Device gpu={card} lang={lang} onFocus={onFocus} /> : '#' + p.gpu}</td>
                    <td className="vx-copy" title={p.user || undefined}>
                      <button
                        type="button"
                        className="vp-user"
                        title={z ? '按此用户筛选' : 'Filter this user'}
                        onClick={() => {
                          setSelf(false)
                          setUser(p.user || null)
                        }}
                      >
                        {p.user || '—'}
                      </button>
                    </td>
                    <td className="vx-copy" title={p.name}>
                      {p.name}
                      {p.framework && (
                        <small>{p.framework === 'pytorch-autograd' ? 'PyTorch · Autograd' : 'PyTorch'}</small>
                      )}
                    </td>
                    <td>{display(p.memory, 1)}</td>
                    <td>{elapsed(p.elapsed)}</td>
                    <td>
                      {p.command ? (
                        <button type="button" className="vx-command" aria-expanded={active} onClick={toggle}>
                          <span>{p.command}</span>
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                  {active && <ProcessDetail sample={sample} proc={p} lang={lang} onFocus={onFocus} />}
                </Fragment>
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
                : self && !sample.user
                  ? z
                    ? '本次采样未提供采集用户名'
                    : 'No remote user in this sample'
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
          ? '同一 PID 可占用多张卡，按设备分别列出。点击 PID 查看全部设备及可见命令，点击用户名筛选。'
          : 'One row per PID and device. Click a PID to inspect all devices and the available command, or a user to filter.'}
      </p>
    </section>
  )
}
