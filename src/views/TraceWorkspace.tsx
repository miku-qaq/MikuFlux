/// <reference types="vite/client" />
import { useState, useEffect, useRef, useMemo } from 'react'
import { Radio, Network, ChevronRight, Cpu, Download, FileUp, X, Activity, LoaderCircle } from 'lucide-react'
import type { Lang } from '../types'
import { deviceLabel } from '../model.ts'
import { native, send, type TrainingResult, type Event } from '../desktop'
import { parseTrace, overlap } from './traceParser'
import { readRecordings, type Recording } from './traceImport'
import TraceWorker from './traceWorker?worker&inline'
import TraceResult, { time } from './Trace'
import './trace-workspace.css'
import type { Connections } from './liveTrace'
import RemoteTraining from './RemoteTraining'
import moe from '../recordings/gloo-moe.json'
import tp from '../recordings/gloo-tp.json'
import pp from '../recordings/gloo-pp.json'

const examples = { MoE: moe, TP: tp, PP: pp }
type Example = keyof typeof examples

type Session = { example?: Example; files: Recording[]; id: number; result?: TrainingResult }
type Props = {
  connections?: Connections
  remote: boolean
  setRemote: (on: boolean) => void
  lang: Lang
  active: boolean
  reduced: boolean
}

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
          devices: [...devices].map(deviceLabel).join(', ') || '—',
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

export default function TraceWorkspace({ lang, active, reduced, connections, remote, setRemote }: Props) {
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
  function loadExample(key: Example) {
    if (loading) return
    finish({
      id: ++seq.current,
      example: key,
      files: [{ name: key + ' · Gloo · CPU', data: parseTrace(examples[key]) }],
    })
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
    <>
      {remote && connections && (
        <section className="vx-root vx-trace">
          <RemoteTraining
            connections={connections}
            lang={lang}
            active={active}
            reduced={reduced}
            back={() => setRemote(false)}
          />
        </section>
      )}
      <section
        hidden={remote}
        ref={root}
        className="vx-root vx-trace"
        data-drag={hover}
        onDragOver={(e) => {
          e.preventDefault()
          setHover(true)
        }}
        onDragLeave={(e) => {
          if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
            setHover(false)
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
            accept=".json,.jsonl,.csv,.gz,.trace,.pftrace,.perfetto-trace,application/json"
            onChange={(e) => {
              void open(Array.from(e.target.files ?? []))
              e.target.value = ''
            }}
          />
          <button type="button" className="vx-btn" onClick={() => input.current?.click()} disabled={loading}>
            {loading ? <LoaderCircle className="loading" size={15} /> : <FileUp size={15} />}
            {loading ? (z ? '处理中…' : 'Working…') : z ? '导入 Trace' : 'Import trace'}
          </button>
          {connections && (
            <button className="vx-btn remote-entry" disabled={loading} onClick={() => setRemote(true)}>
              <Radio size={14} />
              {z ? '远程订阅' : 'Remote stream'}
            </button>
          )}
          {native && session && trainingButton}
          {session && (
            <select
              disabled={loading}
              className="lab-example"
              aria-label={z ? '分布式实测' : 'Recorded training'}
              value={session.example ?? ''}
              onChange={(e) => loadExample(e.target.value as Example)}
            >
              <option value="" disabled>
                {z ? '分布式实测' : 'Recordings'}
              </option>
              <option value="MoE">MoE · EP + DP</option>
              <option value="TP">TP · {z ? '张量并行' : 'Tensor parallel'}</option>
              <option value="PP">PP · {z ? '流水线并行' : 'Pipeline parallel'}</option>
            </select>
          )}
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
              : error === 'nsight'
                ? z
                  ? '请选择 Nsight Systems 的 cuda_gpu_trace CSV，表头需含时间单位。'
                  : 'Choose a cuda_gpu_trace CSV with explicit time units.'
                : error === 'hardware'
                  ? z
                    ? '联合记录中的硬件采样无效、时间异常或超出容量限制。'
                    : 'Invalid, out-of-order or oversized hardware capture.'
                  : error === 'count'
                    ? z
                      ? '一次最多选择 16 份记录。'
                      : 'Select up to 16 traces.'
                    : error === 'perfetto'
                      ? z
                        ? '仅支持同一时钟的已配对 Perfetto TrackEvent 区间，暂不支持内嵌压缩或混合时钟。'
                        : 'Requires paired Perfetto TrackEvent slices on one clock. Embedded compression and mixed clocks are unsupported.'
                      : error === 'training'
                        ? z
                          ? '未能获得本机训练结果，请重试。'
                          : 'No local training result. Try again.'
                        : error === 'empty'
                          ? z
                            ? '没有找到有效的持续时间事件。'
                            : 'No valid duration events found.'
                          : z
                            ? '无法读取。请选择 Chrome Trace、JSONL、Nsight CSV 或 Perfetto 文件。'
                            : 'Could not read file. Choose Chrome Trace, JSONL, Nsight CSV or Perfetto.'}
          </p>
        )}
        {session ? (
          <>
            {session.example && (
              <div className="moe-origin">
                <span>
                  <Network size={14} />
                  {z ? '双进程 CPU 实测回放' : 'Recorded on two CPU processes'}
                </span>
                <span>
                  PyTorch · Gloo　
                  {session.example === 'MoE'
                    ? z
                      ? 'EP 2 · DP 2　4 个专家　Top-1'
                      : 'EP 2 · DP 2　4 experts　Top-1'
                    : session.example === 'TP'
                      ? z
                        ? 'TP 2 · 隐藏维度 96 → 48 × 2'
                        : 'TP 2 · Hidden size 96 → 48 × 2'
                      : z
                        ? 'PP 2 · 每步 4 个微批'
                        : 'PP 2 · 4 microbatches/step'}
                </span>
                <span>{z ? '预热后 3 步 · 主机调用耗时' : 'Three steps after warm-up · Host timings'}</span>
              </div>
            )}
            {local && (
              <div className="trace-loss">
                <span>
                  Transformer · {local.parameters.toLocaleString()} {z ? '参数' : 'parameters'} ·{' '}
                  {local.tokens} tokens · Adam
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
              active={active && !remote}
              reduced={reduced}
              local={!!local || !!session.example}
            />
          </>
        ) : (
          <div className="training-start">
            <button
              type="button"
              className="vx-drop"
              disabled={loading}
              onClick={() => input.current?.click()}
            >
              <FileUp size={28} strokeWidth={1.4} />
              <strong>
                {z
                  ? '拖入 PyTorch Profiler、Chrome Trace、Nsight CSV 或 Perfetto'
                  : 'Drop PyTorch Profiler, Chrome, Nsight CSV or Perfetto traces'}
              </strong>
              <span>
                {z
                  ? '最多 16 个文件 · JSON / JSONL / CSV / PFTRACE / GZ · 合计 ≤ 96 MiB'
                  : 'Up to 16 files · JSON / JSONL / CSV / PFTRACE / GZ · ≤ 96 MiB total'}
              </span>
              <span>
                {z
                  ? '只在本机解析，按 Rank、设备和算子回放。'
                  : 'Inspect ranks, devices and operators locally.'}
              </span>
            </button>
            <div className="training-options">
              {native && (
                <div className="training-run">
                  <Cpu size={26} strokeWidth={1.4} />
                  <div>
                    <strong>{z ? '在这台 Mac 上训练 Transformer' : 'Train a small model on this Mac'}</strong>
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
              <div className="training-run training-moe">
                <Network size={26} strokeWidth={1.4} />
                <div>
                  <strong>{z ? '回放双进程分布式训练' : 'Replay distributed training'}</strong>
                  <p>
                    {z
                      ? '查看 MoE 专家路由、张量分片与归约，或按微批对照两个流水线阶段。'
                      : 'Inspect MoE routing, tensor sharding or a two-stage pipeline by microbatch.'}
                  </p>
                  <small>
                    {z
                      ? '本机 PyTorch · Gloo · 预热后 3 步 · 离线回放'
                      : 'Local PyTorch · Gloo · 3 steps after warm-up · Offline'}
                  </small>
                </div>
                <div className="lab-actions">
                  <button className="vx-btn moe-replay" disabled={loading} onClick={() => loadExample('MoE')}>
                    <Network size={15} />
                    {z ? '回放 MoE' : 'Replay MoE'}
                  </button>
                  <button className="vx-btn tp-replay" disabled={loading} onClick={() => loadExample('TP')}>
                    {z ? '张量并行' : 'Tensor parallel'}
                  </button>
                  <button className="vx-btn pp-replay" disabled={loading} onClick={() => loadExample('PP')}>
                    {z ? '流水线并行' : 'Pipeline'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </section>
    </>
  )
}
