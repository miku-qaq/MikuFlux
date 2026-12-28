import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Cpu,
  Grid3X3,
  Layers3,
  Minus,
  Plus,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircuitBoard,
  AlignJustify,
  ArrowUpRight,
} from 'lucide-react'
import type { Lang, Sample } from '../types'
import type { Job } from '../views/jobs'
import JobHistory from './JobHistory'
import { fmt, gib } from '../model'
import { studio } from './palette'
import { jobStage, type JobFrame, type JobView } from './jobStage'
import { layerCount, layerTrail, maxSheets, processSM, recordedEvent, sheetRange } from './jobLayers'
import './jobScene.css'

interface Props extends JobFrame {
  lang: Lang
  logIndex?: number
  reviewing?: boolean
  destination?: { title: string; jump: () => void }
  task: Job
  history: Sample[]
  sample: Sample
  seek?: (ts: number) => void
}

export default function JobScene({ task, history, sample, seek, destination, ...props }: Props) {
  const { gpu, job, lang, theme, entry, reviewing } = props
  const z = lang === 'zh'
  const holder = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const stage = useRef<ReturnType<typeof jobStage> | null>(null)
  const [failed, fail] = useState(false)
  const layers = layerCount(job.layers)
  const event = recordedEvent(job, entry)
  const trail = useMemo(() => layerTrail(job, props.logIndex), [job, props.logIndex])
  const recorded = event != null && event.sheet >= 0
  const stageName =
    event?.stage &&
    {
      forward: z ? '前向' : 'Forward',
      backward: z ? '反向' : 'Backward',
      optimizer: z ? '更新' : 'Update',
    }[event.stage]
  const note = [stageName, event?.ordinal && (z ? '第 ' + event.ordinal + ' 层' : 'Layer ' + event.ordinal)]
    .filter(Boolean)
    .join(' · ')
  const sheets = Math.min(layers ?? 1, maxSheets)
  const sampled = layers != null && layers > maxSheets
  const [mode, setMode] = useState<JobView>('iso')
  const [choice, select] = useState(-1)
  const opened = sheets > 1 && choice >= 0
  const index = opened ? Math.min(choice, sheets - 1) : -1
  const range = opened && layers ? sheetRange(layers, index) : ''
  function inspect(i: number) {
    select(i)
    setMode((previous) => (previous === 'card' ? 'iso' : previous))
  }
  function fold() {
    select(-1)
    setMode('iso')
  }
  useLayoutEffect(() => {
    select(-1)
  }, [layers, job.started])
  const detail = recorded
    ? z
      ? '描边标出所示日志记录所在的层组，层号从 1 起算。箭头连接同一步内连续记录的相邻层。紫色环表示优化器更新，金色为手动选中。下方封装为整卡采样。'
      : 'The rim marks the selected log entry’s layer group, numbered from 1. Arrows connect consecutive layers in a step. Violet marks an optimizer update. Gold marks your selection. The package shows device metrics.'
    : gpu.vendor === 'Ascend'
      ? z
        ? '上方是静态进程示意，下方封装表示整卡负载。'
        : 'The upper schematic is static. The package shows whole-device load.'
      : layers != null
        ? z
          ? '下方封装是整卡采样。上方薄片仅示意模型结构，无法定位正在执行的层。'
          : 'The package shows device metrics. The stack represents structure only. Current layer is unknown.'
        : z
          ? '上方阵列仅表示进程 SM 活动。缺测时保持静态。下方封装表示整卡负载。'
          : 'The upper array shows sampled process SM activity and stays static when unavailable. The package shows whole-device load.'
  useLayoutEffect(() => {
    const node = root.current!
    const tags = ['process', 'device'].map((id) => ({
      label: node.querySelector<HTMLElement>('.mf-js-' + id)!,
      path: node.querySelector<SVGPathElement>('.mf-js-' + id + '-lead path')!,
      dot: node.querySelector<SVGCircleElement>('.mf-js-' + id + '-lead circle')!,
    }))
    try {
      stage.current = jobStage(holder.current!, props, tags, () => fail(true), inspect)
    } catch (e) {
      console.error('Job WebGL unavailable', e)
      fail(true)
    }
    return () => {
      stage.current?.dispose()
      stage.current = null
    }
  }, [])
  useLayoutEffect(() => {
    stage.current?.sync({ ...props, trail }, mode, index)
  }, [
    gpu,
    job,
    entry,
    trail,
    reviewing,
    theme,
    lang,
    props.animate,
    props.logAnimate,
    props.reduced,
    props.quality,
    props.glow,
    props.shadows,
    mode,
    index,
  ])
  const sm = processSM(gpu, job.sm)
  return (
    <div
      ref={root}
      className="mf-job-scene"
      style={{ background: studio[theme].backdrop }}
      data-layers={layers ? sheets : undefined}
      data-view={mode}
      data-expanded={opened}
      data-recorded-sheet={recorded ? event.sheet : undefined}
      data-stage={event?.stage ?? (entry?.route ? 'route' : undefined)}
      data-log-step={entry?.step}
    >
      <div className="mf-js-canvas" ref={holder} aria-label={detail} role="img" />
      {!layers && mode !== 'card' && seek && <JobHistory {...{ task, history, sample, seek, z }} />}
      {!failed ? (
        <>
          <svg aria-hidden className="mf-js-leads">
            {['process', 'device'].map((id) => (
              <g key={id} className={'mf-js-' + id + '-lead'}>
                <path fill="none" />
                <circle r="2.35" />
              </g>
            ))}
            <g className="mf-js-map-lead" visibility="hidden">
              <path fill="none" />
              <circle r="2.5" />
            </g>
          </svg>
          {trail && layers && sheets > 1 && mode !== 'card' && (
            <section
              className="mf-js-map"
              aria-label={z ? '当前训练步的层组记录' : 'Logged layer groups in this step'}
              title={
                z
                  ? '仅标记本步已回放的日志。空白表示未见记录。点击层组可单独查看结构。'
                  : 'Only records up to this cursor in this step. Blank means no evidence. Select a group to inspect it.'
              }
            >
              <header>
                {z ? '层组记录' : 'Layer log'}
                <span>Step {trail.step}</span>
              </header>
              <div className="mf-js-map-key">
                <span>{z ? '层号' : 'Layers'}</span>
                <span>{z ? '前向' : 'Fwd'}</span>
                <span>{z ? '反向' : 'Bwd'}</span>
              </div>
              {trail.groups.map(({ forward, backward }, i) => {
                const active = event?.sheet === i
                const label = sheetRange(layers, i)
                const description = [
                  (z ? '第 ' : 'L') + label + (z ? ' 层' : ''),
                  forward.length > 0 && (z ? '前向 ' : 'Forward ') + forward.join(', '),
                  backward.length > 0 && (z ? '反向 ' : 'Backward ') + backward.join(', '),
                  !forward.length && !backward.length && (z ? '未见记录' : 'No records'),
                ]
                  .filter(Boolean)
                  .join(' · ')
                return (
                  <button
                    key={i}
                    type="button"
                    aria-current={active}
                    aria-pressed={i === index}
                    aria-label={description}
                    title={description}
                    tabIndex={i === (opened ? index : recorded ? event.sheet : 0) ? 0 : -1}
                    onClick={() => inspect(i)}
                    onKeyDown={(e) => {
                      const item = e.currentTarget
                      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                      e.preventDefault()
                      e.stopPropagation()
                      const next =
                        e.key === 'ArrowDown' ? item.nextElementSibling : item.previousElementSibling
                      if (next instanceof HTMLButtonElement) next.focus()
                    }}
                  >
                    <span>{label}</span>
                    <i data-seen={forward.length > 0} data-current={active && event.stage === 'forward'} />
                    <i data-seen={backward.length > 0} data-current={active && event.stage === 'backward'} />
                  </button>
                )
              })}
            </section>
          )}
          <div className="mf-js-toolbar" role="group" aria-label={z ? '三维视角' : '3D view'}>
            {(
              [
                ['out', Minus, z ? '缩小' : 'Zoom out'],
                ['reset', RotateCcw, z ? '复位' : 'Reset view'],
                ['in', Plus, z ? '放大' : 'Zoom in'],
              ] as const
            ).map(([action, Icon, label]) => (
              <button
                key={action}
                type="button"
                title={label}
                aria-label={label}
                onClick={() => {
                  if (action === 'reset') setMode('iso')
                  stage.current?.control(action)
                }}
              >
                <Icon size={14} />
              </button>
            ))}
          </div>
          <div className="mf-js-presets" role="group" aria-label={z ? '机位' : 'Presets'}>
            {(
              [
                ['front', AlignJustify, z ? '正面' : 'Front'],
                ['card', CircuitBoard, z ? '封装特写' : 'Package close-up'],
              ] as const
            ).map(([id, Icon, label]) => (
              <button
                type="button"
                key={id}
                title={label}
                aria-label={label}
                aria-pressed={mode === id}
                onClick={() => {
                  if (id === 'card') select(-1)
                  setMode(mode === id ? 'iso' : id)
                }}
              >
                <Icon size={14} />
              </button>
            ))}
          </div>
          {sheets > 1 && (
            <div className="mf-js-sheets">
              <button
                type="button"
                className="mf-js-toggle"
                aria-label={opened ? (z ? '收起' : 'Fold') : z ? '展开层组' : 'Explore layers'}
                aria-expanded={opened}
                onClick={() =>
                  opened ? fold() : inspect(recorded ? event.sheet : Math.floor((sheets - 1) / 2))
                }
                title={
                  z
                    ? '层号从 1 起算，金色仅表示手动选中的层组'
                    : 'One-based layer groups, independent of execution'
                }
              >
                {opened ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />}
                <span>{opened ? (z ? '收起' : 'Fold') : z ? '展开层组' : 'Explore layers'}</span>
              </button>
              {opened && (
                <div className="mf-js-explore">
                  <div>
                    <button
                      type="button"
                      disabled={!index}
                      aria-label={z ? '上一组' : 'Previous group'}
                      onClick={() => select(index - 1)}
                    >
                      <ChevronLeft size={13} />
                    </button>
                    <output>
                      {z ? '第 ' + range + ' 层' : (range.includes('–') ? 'Layers ' : 'Layer ') + range}
                    </output>
                    <button
                      type="button"
                      disabled={index === sheets - 1}
                      aria-label={z ? '下一组' : 'Next group'}
                      onClick={() => select(index + 1)}
                    >
                      <ChevronRight size={13} />
                    </button>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max={sheets - 1}
                    value={index}
                    aria-label={z ? '结构分组' : 'Layer group'}
                    aria-valuetext={range}
                    onChange={(e) => select(+e.target.value)}
                  />
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="mf-js-error" role="status">
          {z ? '三维视图不可用' : '3D unavailable'}
        </div>
      )}
      <div className="mf-js-tag mf-js-process" title={detail}>
        <div>
          {layers ? <Layers3 size={13} /> : <Grid3X3 size={13} />}
          <b>
            {layers
              ? z
                ? layers + ' 层' + (opened ? ' · 结构浏览' : sampled ? ' · ' + sheets + ' 组' : ' · 结构示意')
                : layers +
                  (layers === 1 ? ' layer · ' : ' layers · ') +
                  (opened ? 'structure' : sampled ? sheets + ' groups' : 'schematic')
              : z
                ? '进程阵列'
                : 'Process array'}
          </b>
        </div>
        <div>
          {gpu.vendor === 'Ascend' ? (z ? '进程活动' : 'Activity') : z ? '进程 SM' : 'Process SM'}
          <strong data-off={sm == null}>{fmt(sm, '%')}</strong>
        </div>
        {trail && layers && sheets > 1 && mode !== 'card' && (
          <div
            className="mf-js-summary"
            title={z ? '本步已回放的日志中有记录的层组数' : 'Groups logged so far in this step'}
          >
            {(['forward', 'backward'] as const).map((phase) => {
              const count = trail.groups.filter((g) => g[phase].length).length
              const label = phase === 'forward' ? (z ? '前向' : 'Fwd') : z ? '反向' : 'Bwd'
              return (
                <span key={phase}>
                  {label} {count}
                  {z ? ' 组' : count === 1 ? ' group' : ' groups'}
                </span>
              )
            })}
          </div>
        )}
        {entry?.route && (
          <div className="mf-js-dispatch">
            <header>
              MoE · {z ? '专家派发' : 'Dispatch'}
              <span>Step {entry.step}</span>
            </header>
            <div>
              <b>R{job.rank}</b>
              <div className="mf-js-lane">
                <span>
                  {entry.route.tokens} {entry.route.tokens === 1 ? 'token' : 'tokens'}
                </span>
                <svg aria-hidden viewBox="0 0 60 8" preserveAspectRatio="none">
                  <path d="M1 4H58 M53 1L58 4 53 7" stroke="currentColor" fill="none" />
                </svg>
              </div>
              <button
                type="button"
                disabled={!destination}
                title={destination?.title}
                aria-label={destination?.title}
                onClick={destination?.jump}
                data-rank={entry.route.peer}
              >
                R{entry.route.peer} · E{entry.route.expert}
                {destination && <ArrowUpRight size={11} />}
              </button>
            </div>
          </div>
        )}
        {event && (
          <button
            className="mf-js-event"
            type="button"
            disabled={!recorded || sheets <= 1 || failed}
            title={
              (z ? '日志记录' : 'Log entry') +
              ' · Step ' +
              (entry?.step ?? job.step) +
              (event.ordinal
                ? (z ? ' · 零基层索引 ' : ' · Zero-based layer index ') + (event.ordinal - 1)
                : '') +
              (recorded && sheets > 1 ? (z ? ' · 定位层组' : ' · Inspect group') : '')
            }
            onClick={() => inspect(event.sheet)}
          >
            <span>{reviewing ? (z ? '回看' : 'Review') : z ? '最近记录' : 'Logged'}</span>
            {note}
            {recorded && sheets > 1 && !failed && <ChevronRight size={12} />}
          </button>
        )}
      </div>
      <div className="mf-js-tag mf-js-device" title={gpu.name}>
        <div>
          <Cpu size={13} />
          <b>
            {gpu.vendor === 'Ascend' ? 'NPU' : 'GPU'} {gpu.index} · {z ? '整卡' : 'Device'}
          </b>
          <strong data-off={gpu.util == null}>{fmt(gpu.util, '%')}</strong>
        </div>
        <div>
          {z ? '显存' : 'VRAM'}
          <span>
            {gib(gpu.memUsed)} / {gib(gpu.memTotal)} GiB
          </span>
        </div>
      </div>
    </div>
  )
}
