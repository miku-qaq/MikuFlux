/// <reference types="vite/client" />
import { useState, useEffect, useRef, useMemo } from 'react'
import { ChevronRight, Cpu, Download, FileUp, X, Activity, LoaderCircle } from 'lucide-react'
import type { Lang } from '../types'
import { native, send, type TrainingResult, type Event } from '../desktop'
import { parseTrace, overlap } from './traceParser'
import { readRecordings, type Recording } from './traceImport'
import TraceWorker from './traceWorker?worker&inline'
import TraceResult, { time } from './Trace'
import './trace-workspace.css'

type Session = { files: Recording[]; id: number; result?: TrainingResult }
type Props = { lang: Lang; active: boolean; reduced: boolean }

function FileList({
  files,
  selected,
  choose,
  lang,
}: {
  files: Recording[]
  selected: number
  choose: (i: number) => void
  lang: Lang
}) {
  const z = lang === 'zh'
  const stats = useMemo(
    () =>
      files.map(({ name, data }) => {
        const ranks = new Set(data.events.map((e) => e.rank).filter(Boolean))
        const devices = new Set(data.events.map((e) => e.device).filter(Boolean))
        const ratio = overlap(data.events).ratio
        return {
          name,
          ranks: [...ranks].join(', ') || '—',
          devices: [...devices].join(', ') || '—',
          ratio: ratio == null ? '—' : (100 * ratio).toFixed(1) + '%',
          events: data.events.length,
          duration: data.duration,
        }
      }),
    [files],
  )
  return (
    <details className="trace-files">
      <summary>
        <ChevronRight size={14} />
        {z ? '文件对比' : 'Compare files'} · {files.length}{' '}
        <span>{z ? '每个文件独立计时，未对齐跨机时钟' : 'Independent timelines · clocks not aligned'}</span>
      </summary>
      <div className="vx-scroll">
        <table className="vx-table">
          <thead>
            <tr>
              <th>{z ? '文件' : 'File'}</th>
              <th>Rank</th>
              <th>{z ? '设备' : 'Device'}</th>
              <th>{z ? '全文件时长' : 'Duration'}</th>
              <th>{z ? '事件数' : 'Spans'}</th>
              <th>{z ? '通信重叠率' : 'Comm. overlap'}</th>
            </tr>
          </thead>
          <tbody>
            {stats.map((s, i) => (
              <tr key={i} data-selected={i === selected}>
                <td>
                  <button onClick={() => choose(i)}>{s.name}</button>
                </td>
                <td>{s.ranks}</td>
                <td>{s.devices}</td>
                <td>{time(s.duration)}</td>
                <td>{s.events.toLocaleString()}</td>
                <td>{s.ratio}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

export default function TraceWorkspace({ lang, active, reduced }: Props) {
  const z = lang === 'zh'
  const [session, setSession] = useState<Session>()
  const [selected, choose] = useState(0)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [hover, setHover] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLElement>(null)
  const seq = useRef(0)
  const worker = useRef<Worker | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const local = session?.result
  function finish(next: Session) {
    choose(0)
    setSession(next)
    setLoading(false)
    setError('')
    root.current?.scrollTo(0, 0)
  }
  useEffect(() => {
    function receive(event: globalThis.Event) {
      const e = (event as CustomEvent<Extract<Event, { type: 'training' }>>).detail
      if (!e || e.id !== seq.current || timer.current == null) return
      window.clearTimeout(timer.current)
      timer.current = undefined
      try {
        const data = parseTrace(e.result)
        finish({ id: e.id, files: [{ name: 'Transformer · CPU', data }], result: e.result })
      } catch {
        setError('training')
        setLoading(false)
      }
    }
    window.addEventListener('mf-training', receive)
    return () => {
      window.removeEventListener('mf-training', receive)
      window.clearTimeout(timer.current)
      worker.current?.terminate()
      seq.current++
    }
  }, [])
  function train() {
    if (!native || loading) return
    const id = ++seq.current
    setLoading(true)
    setError('')
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      setLoading(false)
      setError('training')
    }, 15000)
    send('trainLocal', { id })
  }
  async function open(files: File[]) {
    if (!files.length || loading) return
    const id = ++seq.current
    setError('')
    setLoading(true)
    try {
      let recordings: Recording[]
      try {
        const parser = new TraceWorker()
        worker.current = parser
        recordings = await new Promise<Recording[]>((resolve, reject) => {
          parser.onerror = (e) => {
            e.preventDefault()
            reject(new Error('worker'))
          }
          parser.onmessageerror = () => reject(new Error('worker'))
          parser.onmessage = ({ data }) =>
            data.recordings ? resolve(data.recordings) : reject(new Error(data.error))
          parser.postMessage(files)
        })
      } catch (e) {
        // Some WKWebViews do not support blob workers on custom URL schemes.
        if (worker.current && e instanceof Error && e.message !== 'worker') throw e
        recordings = await readRecordings(files)
      } finally {
        worker.current?.terminate()
        worker.current = null
      }
      if (seq.current === id) finish({ files: recordings, id })
    } catch (e) {
      if (id === seq.current) {
        setError(e instanceof Error ? e.message : 'format')
        setLoading(false)
      }
    }
  }
  function clear() {
    seq.current++
    setSession(undefined)
    setError('')
    choose(0)
  }
  const trainingButton = (
    <button
      type="button"
      className="vx-btn local-train"
      onClick={train}
      disabled={loading}
      title={z ? '在本机 CPU 上训练 3 步，完成后打开回放' : 'Train on this Mac for three steps, then replay'}
    >
      <Cpu size={15} />
      {z ? '本机训练 3 步' : 'Train 3 steps locally'}
    </button>
  )
  return (
    <section
      ref={root}
      className="vx-root vx-trace"
      data-drag={hover}
      onDragOver={(e) => {
        e.preventDefault()
        setHover(true)
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setHover(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setHover(false)
        void open(Array.from(e.dataTransfer.files))
      }}
    >
      <div className="vx-header">
        <h2>{local ? (z ? '本机训练' : 'Local training') : z ? '离线追踪' : 'Offline trace'}</h2>
        <input
          ref={input}
          hidden
          type="file"
          multiple
          accept=".json,.gz,.trace,application/json"
          onChange={(e) => {
            void open(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        <button type="button" className="vx-btn" onClick={() => input.current?.click()} disabled={loading}>
          {loading ? <LoaderCircle className="loading" size={15} /> : <FileUp size={15} />}
          {loading ? (z ? '处理中…' : 'Working…') : z ? '导入 Trace' : 'Import trace'}
        </button>
        {native && session && trainingButton}
        {local && (
          <button
            type="button"
            className="vx-btn"
            onClick={() => send('save', { format: 'json', training: true, text: JSON.stringify(local) })}
          >
            <Download size={14} />
            {z ? '导出训练记录' : 'Export trace'}
          </button>
        )}
        {session && (
          <div className="vx-source">
            {session.files.length === 1 ? (
              <span>{session.files[0].name}</span>
            ) : (
              <select
                value={selected}
                aria-label={z ? '追踪文件' : 'Trace file'}
                onChange={(e) => choose(Number(e.target.value))}
              >
                {session.files.map(({ name }, i) => (
                  <option key={i} value={i}>
                    {i + 1} · {name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="vx-btn vx-icon"
              disabled={loading}
              title={z ? '移除追踪' : 'Clear trace'}
              onClick={clear}
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
      {error && (
        <p className="vx-file-error" role="alert">
          {error === 'large'
            ? z
              ? '文件合计或解压后超过 96 MiB。'
              : 'Combined input or decompressed data exceeds 96 MiB.'
            : error === 'count'
              ? z
                ? '一次最多选择 16 份记录。'
                : 'Select up to 16 traces.'
              : error === 'training'
                ? z
                  ? '未能获得本机训练结果，请重试。'
                  : 'No local training result. Try again.'
                : error === 'empty'
                  ? z
                    ? '未找到有效的 X 或 B/E 时长事件。'
                    : 'No valid X or B/E spans found.'
                  : z
                    ? '无法读取。请选择 Chrome Trace 格式的 JSON 或 JSON.GZ 文件。'
                    : 'Could not read file. Choose Chrome Trace JSON or JSON.GZ.'}
        </p>
      )}
      {session ? (
        <>
          {local && (
            <div className="trace-loss">
              <span>
                Transformer · {local.parameters.toLocaleString()} {z ? '参数' : 'parameters'} · {local.tokens}{' '}
                tokens · Adam
              </span>
              <strong>
                <Activity size={14} /> {z ? '更新前损失' : 'Loss before update'}
              </strong>
              {local.losses.map((v, i) => (
                <span key={i}>
                  Step {i + 1} <b>{v.toFixed(4)}</b>
                </span>
              ))}
            </div>
          )}
          {session.files.length > 1 && (
            <FileList files={session.files} selected={selected} choose={choose} lang={lang} />
          )}
          <TraceResult
            key={session.id + '-' + selected}
            data={session.files[selected].data}
            lang={lang}
            active={active}
            reduced={reduced}
            local={!!local}
          />
        </>
      ) : (
        <div className="training-start">
          <button type="button" className="vx-drop" disabled={loading} onClick={() => input.current?.click()}>
            <FileUp size={28} strokeWidth={1.4} />
            <strong>
              {z ? '拖入 PyTorch Profiler 或 Chrome Trace' : 'Drop PyTorch Profiler or Chrome traces'}
            </strong>
            <span>
              {z
                ? '最多 16 个文件 · JSON / JSON.GZ · 合计 ≤ 96 MiB'
                : 'Up to 16 files · JSON / JSON.GZ · ≤ 96 MiB total'}
            </span>
            <span>
              {z
                ? '只在本机解析，按 Rank、设备和算子回放。'
                : 'Inspect ranks, devices and operators locally.'}
            </span>
          </button>
          {native && (
            <div className="training-run">
              <Cpu size={26} strokeWidth={1.4} />
              <div>
                <strong>
                  {z ? '没有追踪文件？在这台 Mac 上跑一次训练。' : 'Train a small model on this Mac'}
                </strong>
                <p>
                  {z
                    ? '单层 Transformer 在本机 CPU 上学习预测下一个字符。记录三步的算子用时和损失，完成后打开三维回放。'
                    : 'A single-layer Transformer learns next-character prediction on the CPU. Replay operator timings and loss from three updates.'}
                </p>
                <small>
                  {z
                    ? '不连接服务器，无需安装 Python 或下载模型。'
                    : 'No SSH, Python or model download required.'}
                </small>
              </div>
              {trainingButton}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
