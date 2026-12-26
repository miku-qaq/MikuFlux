import { useState, useEffect, useMemo, useRef } from 'react'
import { ArrowLeft, Radio, Pause, Play, Download, Square, ChevronRight, FileClock } from 'lucide-react'
import type { Lang } from '../types'
import { authHints } from '../connectionHelp'
import { send, type StreamMessage } from '../desktop'
import {
  startFeed,
  updateFeed,
  subscribed,
  viewRun,
  limit,
  annotation,
  type Connections,
  type Feed,
} from './liveTrace'
import type { TraceData, Span } from './traceParser'
import TraceResult, { time } from './Trace'
import CorrelatedScene from './CorrelatedScene'
import { lastFullStep } from './traceSteps'
import { exportHardware } from './traceHardware'
import type { Sample } from '../types'
import LossTrend from './LossTrend'
import ParallelSchedule from './ParallelSchedule'
import RouteMap from './RouteMap'
import ModelFlow from './ModelFlow.tsx'
import HostSample from './HostSample'
import './remote-training.css'

type Snapshot = {
  samples: Sample[]
  data: TraceData
  cursor: number
  event?: Span
  step?: Span
  raw: unknown[]
  run: string
}
interface Props {
  lang: Lang
  connections: Connections
  active: boolean
  reduced: boolean
  back: () => void
}
let counter = 0
const notes: Record<string, [string, string]> = {
  missing: ['尚无事件文件，等待训练端写入', 'Waiting for the training process to create the file'],
  empty: ['等待第一条完整记录', 'Waiting for the first complete line'],
  removed: ['文件已移除，等待重新创建', 'File removed. Waiting for a new file'],
  rotated: ['文件已轮换', 'File replaced'],
  truncated: ['文件已截断', 'File truncated'],
  overflow: ['积压超出读取窗口，已跳至尾部', 'Backlog exceeded the window. Skipped to tail'],
  alias: ['SSH 别名无效，请刷新服务器列表', 'Unknown SSH alias. Refresh server list'],
  probe: ['读取器不可用', 'Reader unavailable'],
  ssh: ['SSH 连接中断', 'SSH connection failed'],
  ...authHints,
  hostKey: ['主机指纹未通过校验，请先核对指纹', 'Host key not trusted. Verify the fingerprint first'],
  python: ['远端需要 Python 3.6 或更高版本', 'Requires remote Python 3.6+'],
  timeout: ['连接或读取超时', 'Connection or read timed out'],
  permission: ['无权读取事件文件', 'Cannot read event file'],
  unsafe: ['事件路径或文件类型不受支持', 'Unsupported file type or path'],
  io: ['读文件失败', 'Read failed'],
  protocol: ['收到无效响应', 'Invalid response'],
  oversize: ['记录过长', 'Record too long'],
  limited: ['超过速率限制', 'Rate limit exceeded'],
  invalid: ['已略过无效记录或其他节点的事件', 'Skipped invalid rows or events from a different node'],
}
function clock(us: number, showDate = false) {
  const d = new Date(us / 1000)
  const date = showDate ? d.toLocaleDateString('sv-SE') + ' ' : ''
  return (
    date +
    d.toLocaleTimeString('en-GB', { hour12: false }) +
    '.' +
    String(d.getMilliseconds()).padStart(3, '0')
  )
}
const empty: never[] = []
export default function RemoteTraining({ connections, active, reduced, lang, back }: Props) {
  const z = lang === 'zh'
  const [host, selectHost] = useState(connections.preferred)
  const [feed, setFeed] = useState<Feed>()
  const [snapshot, freeze] = useState<Snapshot>()
  const [pinned, pin] = useState<string>()
  const [now, tick] = useState(Date.now)
  const id = useRef<number | undefined>(undefined)
  const busy = !!feed && subscribed(feed)
  const current = connections.hosts.find((h) => h.name === host)
  const source = { host, samples: snapshot?.samples ?? current?.rows ?? empty, locate: connections.locate }
  const view = useMemo(() => viewRun(feed?.records ?? empty, pinned), [feed?.records, pinned])
  const note = (key?: string) => (key ? (notes[key]?.[z ? 0 : 1] ?? key) : '')
  function stop() {
    if (!id.current) return
    id.current = undefined
    send('traceStop')
    setFeed((f) => (f && subscribed(f) ? { ...f, status: 'stopped', reason: undefined } : f))
  }
  useEffect(() => {
    function receive(ev: Event) {
      const msg = (ev as CustomEvent<StreamMessage>).detail
      if (!msg || msg.id !== id.current) return
      const at = Date.now()
      setFeed((old) => (old ? updateFeed(old, msg, at) : old))
      tick(at)
    }
    window.addEventListener('mf-stream', receive)
    return () => {
      window.removeEventListener('mf-stream', receive)
      if (id.current) send('traceStop')
      id.current = undefined
    }
  }, [])
  useEffect(() => {
    if (!connections.selected || !current) stop()
  }, [connections.selected, !!current])
  useEffect(() => {
    if (!busy || !active) return
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [busy, active])
  function start() {
    if (busy || !current || !connections.selected) return
    const n = ++counter
    id.current = n
    freeze(undefined)
    pin(undefined)
    setFeed(startFeed(host, n))
    send('traceStart', { host, id: n })
  }
  function pause(cursor?: number, event?: Span, step?: Span) {
    if (!view.data) return
    freeze({
      samples: source.samples,
      data: view.data,
      cursor: cursor ?? view.cursor,
      raw: view.raw,
      event,
      step,
      run: view.run,
    })
  }
  const inspect = (e: Span) => pause(e.start, e)
  const data = snapshot?.data ?? view.data
  const capture = useMemo(
    () => data && exportHardware(source.samples, host, data.origin, data.origin + data.duration),
    [source.samples, host, data],
  )
  const replay = useMemo(() => view.data && lastFullStep(view.data.events), [view.data])
  const last = view.last
  const activeSpans = view.data
    ? view.data.events.filter((e) => e.start <= view.cursor && e.end > view.cursor)
    : []
  const idle = feed?.received == null ? null : Math.max(0, Math.floor((now - feed.received) / 1000))
  const state = !feed
    ? z
      ? '未订阅'
      : 'Not subscribed'
    : feed.status === 'error'
      ? z
        ? '订阅失败'
        : 'Subscription failed'
      : feed.status === 'stopped'
        ? z
          ? '已停止'
          : 'Stopped'
        : feed.status === 'connecting'
          ? z
            ? '连接中'
            : 'Connecting'
          : feed.status === 'waiting'
            ? z
              ? '等待文件'
              : 'Waiting for file'
            : !feed.records.length
              ? z
                ? '等待事件'
                : 'Waiting for events'
              : z
                ? '已订阅'
                : 'Subscribed'
  return (
    <div className="stream-panel">
      <div className="vx-header">
        <button
          onClick={() => {
            stop()
            back()
          }}
          className="vx-btn"
        >
          <ArrowLeft size={14} />
          {z ? '离线追踪' : 'Offline trace'}
        </button>
        <h2>{z ? '远程训练' : 'Remote training'}</h2>
        <select
          aria-label={z ? '订阅服务器' : 'Stream host'}
          disabled={busy}
          value={current ? host : ''}
          onChange={(e) => {
            selectHost(e.target.value)
            setFeed(undefined)
            freeze(undefined)
            pin(undefined)
          }}
        >
          <option value="">{z ? '选择 SSH 别名' : 'Select SSH alias'}</option>
          {connections.hosts.map((s) => (
            <option value={s.name} key={s.name}>
              {s.name}
            </option>
          ))}
        </select>
        {busy ? (
          <button type="button" className="vx-btn stream-stop" onClick={stop}>
            <Square size={13} />
            {z ? '停止订阅' : 'Stop stream'}
          </button>
        ) : (
          <button disabled={!current} className="vx-btn stream-start" onClick={start}>
            <Radio size={14} />
            {z ? '开始订阅' : 'Subscribe'}
          </button>
        )}
        <div className="vx-source" role="status" data-state={feed?.status}>
          {state}
        </div>
      </div>
      <div className="stream-intro">
        <FileClock size={15} />
        <code>~/.local/share/mikuflux/events.jsonl</code>
        <span>
          {z ? '独立只读 SSH · 离开训练页停止订阅' : 'Read-only SSH · Leaving training stops subscription'}
        </span>
      </div>
      {feed?.reason && feed.status !== 'reset' && (
        <p className="stream-note" role={feed.status === 'error' ? 'alert' : 'status'}>
          {note(feed.reason)}
        </p>
      )}
      {feed && (feed.dropped > 0 || feed.resets > 0 || feed.evicted > 0) && (
        <p className="stream-note" role="status">
          {feed.resets > 0 && (
            <span>
              {note(feed.resetReason)} · {z ? '窗口已重置' : 'Window reset'} × {feed.resets}　
            </span>
          )}
          {z ? '丢弃记录' : 'Dropped'} {feed.dropped} · {z ? '窗口淘汰' : 'Evicted'} {feed.evicted}
        </p>
      )}
      {(data || view.runs.length > 0) && (
        <div className="stream-strip">
          {snapshot ? (
            <b>
              {snapshot.run || (z ? '未标运行' : 'Unlabelled run')} · {z ? '冻结快照' : 'Snapshot'}
            </b>
          ) : (
            <select
              value={pinned == null ? '' : 'run:' + pinned}
              aria-label={z ? '训练任务' : 'Training run'}
              onChange={(e) => pin(e.target.value ? e.target.value.slice(4) : undefined)}
            >
              <option value="">
                {z ? '跟随最新任务' : 'Follow newest run'}
                {view.run ? ' · ' + view.run : ''}
              </option>
              {[...new Set([...view.runs, ...(pinned != null ? [pinned] : [])])].map((r) => (
                <option key={r} value={'run:' + r}>
                  {r || (z ? '未标运行' : 'Unlabelled run')}
                </option>
              ))}
            </select>
          )}
          <span>
            {(snapshot?.raw ?? view.raw).length} {z ? '条事件' : 'spans'}
          </span>
          {idle != null && busy && (
            <span className="stream-age" data-late={idle >= 5}>
              {z ? '最近收包' : 'Last receipt'} {idle} s {z ? '前' : 'ago'}
            </span>
          )}
          <div className="spacer" />
          {snapshot ? (
            <button className="vx-btn stream-resume" onClick={() => freeze(undefined)}>
              <Play size={13} />
              {busy ? (z ? '继续跟随' : 'Follow stream') : z ? '返回记录' : 'Back to records'}
            </button>
          ) : (
            <button className="vx-btn stream-freeze" disabled={!data} onClick={() => pause()}>
              <Pause size={13} />
              {z ? '冻结并分析' : 'Freeze & analyze'}
            </button>
          )}
          <button
            className="vx-btn stream-export"
            disabled={!data}
            onClick={() =>
              send('save', {
                format: 'json',
                stream: true,
                text: JSON.stringify({ traceEvents: snapshot?.raw ?? view.raw }),
              })
            }
          >
            <Download size={13} />
            {z ? '导出事件' : 'Export events'}
          </button>
          {capture && (
            <button
              className="vx-btn stream-combined"
              title={
                z
                  ? '导出事件及对应的硬件采样，含设备 UUID。'
                  : 'Save events and matching hardware samples including device UUIDs.'
              }
              onClick={() =>
                send('save', {
                  format: 'json',
                  stream: true,
                  combined: true,
                  text: JSON.stringify({ traceEvents: snapshot?.raw ?? view.raw, mikufluxHardware: capture }),
                })
              }
            >
              <Download size={13} />
              {z ? '导出联合记录' : 'Export with hardware'}
            </button>
          )}
        </div>
      )}
      {snapshot ? (
        <TraceResult
          lang={lang}
          active={active}
          reduced={reduced}
          data={snapshot.data}
          timing={source}
          initialCursor={snapshot.cursor}
          initialSelection={snapshot.event}
          initialStep={snapshot.step}
          local={false}
        />
      ) : view.data && last ? (
        <div className="stream-live">
          <div className="stream-summary">
            <time>{clock(view.data.origin + last.end, true)}</time>
            <b>{last.name}</b>
            <span>{annotation(last, z)}</span>
            <LossTrend events={view.data.events} cursor={view.cursor} lang={lang} seek={(v) => pause(v)} />
            {replay && (
              <button
                className="vx-btn stream-step"
                onClick={() => pause(replay.marker.start, undefined, replay.marker)}
              >
                <Play size={13} />
                {z ? '回放第 ' + replay.number + ' 步' : 'Replay step ' + replay.number}
              </button>
            )}
            <small>{z ? '事件结束时间 · 本地时区' : 'Event end · local timezone'}</small>
          </div>
          {active && (
            <CorrelatedScene
              timing={source}
              origin={view.data.origin}
              spans={activeSpans}
              animate={false}
              latest
              events={view.data.events}
              cursor={view.cursor}
              lang={lang}
              inspect={inspect}
              reduced={reduced}
            />
          )}
          <ParallelSchedule
            events={view.data.events}
            cursor={view.cursor}
            lang={lang}
            seek={(v) => pause(v)}
            inspect={inspect}
          />
          <RouteMap events={view.data.events} cursor={view.cursor} lang={lang} seek={(v) => pause(v)} />
          <ModelFlow
            events={view.data.events}
            cursor={view.cursor}
            lang={lang}
            inspect={inspect}
            seek={(v) => pause(v)}
          />
          <HostSample
            source={source}
            lang={lang}
            us={view.data.origin + view.cursor}
            devices={activeSpans.map((e) => e.device)}
          />
          <h3>{z ? '最近完成 · 点击查看原始事件' : 'Recent completions · Select to inspect'}</h3>
          <div className="stream-list">
            {view.recent.slice(0, 8).map((e, i) => (
              <button key={i} onClick={() => inspect(e)}>
                <time>{clock(view.data.origin + e.end)}</time>
                <span>{e.rank ? 'Rank ' + e.rank : '—'}</span>
                <strong>{e.name}</strong>
                <span>{annotation(e, z)}</span>
                <b>{time(e.end - e.start)}</b>
                <ChevronRight size={13} />
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="stream-empty">
          <Radio size={32} strokeWidth={1.4} />
          <h3>{z ? '跟踪训练进程写出的事件' : 'Follow events recorded by your training process'}</h3>
          <p>
            {z
              ? '选择服务器并开始订阅。应用只读取上面的文件，不会安装软件、注入进程或启动训练。没有记录时，先在自己的训练脚本中接入记录器。'
              : 'Select a server to read its event file. The app never installs software, attaches to processes or starts training. Enable the recorder in your own job first.'}
          </p>
          <button className="vx-btn save-recorder" onClick={() => send('saveRecorder')}>
            <Download size={14} />
            {z ? '保存 Python 记录器' : 'Save Python recorder'}
          </button>
          <pre>
            {
              'import os\nfrom mikuflux_events import Recorder\n\nrun = os.environ["MIKUFLUX_RUN_ID"]\nwith Recorder(run=run, rank=rank) as log:\n    with log.span("Forward", step=step):\n        output = model(batch)'
            }
          </pre>
          <p>
            {z
              ? '启动前生成新的 MIKUFLUX_RUN_ID，同一作业的所有 Rank 共用。请使用节点本地目录。记录器测量主机调用耗时，无法表示 GPU kernel 真实时长。'
              : 'Set a fresh MIKUFLUX_RUN_ID shared by all ranks of each job. Use node-local storage. Host spans do not measure GPU kernel duration.'}
          </p>
          <small>
            {z
              ? '仅在内存保留最近 ' + limit + ' 条记录，重连会清空窗口。'
              : 'Latest ' + limit + ' records in memory. Reconnecting resets the window.'}
          </small>
        </div>
      )}
    </div>
  )
}
