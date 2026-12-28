import { useMemo, useRef, useState, type PointerEvent } from 'react'
import {
  ChevronDown,
  ChevronUp,
  ChartNoAxesCombined,
  Download,
  Pause,
  Play,
  Radio,
  SkipBack,
  Square,
} from 'lucide-react'
import { waveform } from './waveform'
import StepTimeline, { type StepSelection } from './views/StepTimeline'
import TrainingActivity from './views/TrainingActivity'
import { stamp, lookup, fmt, rate, nearestBefore } from './model'
import { Icon, Select } from './ui'
import { exportSamples } from './desktop'
import type { Lang, Sample } from './types'

type Props = {
  rows: Sample[]
  selected: number | null
  select: (idx: number) => void
  lang: Lang
  at: number | null
  playing: boolean
  seek: (t: number | null) => void
  togglePlay: () => void
  speed: number
  setSpeed: (v: number) => void
  expanded: boolean
  toggle: () => void
  measured?: boolean
  full?: boolean
  range: number
  setRange: (value: number) => void
  resize: (v: number) => void
  available: boolean
  training?: StepSelection
  resumeTraining?: { label: string; open: () => void }
}
export default function Timeline({
  rows,
  selected,
  select,
  lang,
  at,
  playing,
  seek,
  togglePlay,
  speed,
  setSpeed,
  expanded,
  toggle,
  full,
  measured = false,
  range,
  setRange,
  resize,
  available,
  training,
  resumeTraining,
}: Props) {
  const z = lang === 'zh'
  const [hover, setHover] = useState<{ ts: number; index: number }>()
  const [track, setTrack] = useState<'steps' | 'activity' | 'curves'>('steps')
  const showSteps = measured && !full && training && track === 'steps'
  const activity = measured && !full && !showSteps && track !== 'curves'
  const [saving, setSaving] = useState(false)
  const tray = useRef<HTMLDivElement>(null)
  const end = rows.at(-1)?.ts ?? Date.now()
  const span = (full ? range : 60) * 1000
  const start = at != null && at < end - span ? Math.max(rows[0]?.ts ?? 0, at - span * 0.65) : end - span
  const last = Math.min(start + span, end)
  const width = Math.max(last - start, 1)
  const pos = (t: number) => Math.min(1, Math.max(0, (t - start) / width))
  const slice = useMemo(
    () => rows.slice(nearestBefore(rows, start - 1) + 1, nearestBefore(rows, last) + 1),
    [rows, start, last],
  )
  const devices = useMemo(() => {
    if (activity || showSteps) return []
    const ids = new Set<number>()
    for (const row of slice) for (const g of row.gpus) ids.add(g.index)
    return Array.from(ids)
      .sort((a, b) => a - b)
      .map((index) => ({ index, lines: waveform(slice, index, start, width) }))
  }, [slice, start, width, activity, showSteps])
  const getTs = (event: PointerEvent<HTMLDivElement>) => {
    const b = event.currentTarget.getBoundingClientRect()
    return Math.max(
      rows[0]?.ts ?? 0,
      start + width * Math.max(0, Math.min(1, (event.clientX - b.left) / b.width)),
    )
  }
  const pointed = hover && lookup(rows, hover.ts)?.gpus.find((g) => g.index === hover.index)
  const options = [60, 300, 900, 3600, 86400].map(
    (v) => [v, v >= 3600 ? v / 3600 + ' h' : v / 60 + ' min'] as const,
  )
  return (
    <div ref={tray} className={'timeline ' + (full ? 'full ' : '') + (expanded ? '' : 'closed')}>
      {!full && (
        <div
          className="handle"
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              resize((tray.current?.getBoundingClientRect().bottom ?? 0) - e.clientY)
          }}
        />
      )}
      <div className="time-head">
        {measured ? (
          <div className="time-switch">
            {training && (
              <button
                aria-pressed={!!showSteps}
                onClick={() => {
                  setTrack('steps')
                  if (!expanded) toggle()
                }}
              >
                {z ? '训练步' : 'Steps'}
              </button>
            )}
            <button
              aria-pressed={activity}
              onClick={() => {
                setTrack('activity')
                if (!expanded) toggle()
              }}
            >
              {z ? '训练负载' : 'Activity'}
            </button>
            <button
              aria-pressed={track === 'curves'}
              onClick={() => {
                setTrack('curves')
                if (!expanded) toggle()
              }}
            >
              {z ? '曲线' : 'Curves'}
            </button>
          </div>
        ) : (
          <button onClick={full ? undefined : toggle} className="time-title">
            <ChartNoAxesCombined size={16} />
            {z ? '时间线' : 'Timeline'}
          </button>
        )}
        {showSteps && training && !playing ? (
          <button
            className="resume-training st-chain"
            aria-pressed={training.chaining}
            title={
              z
                ? '从最早可回放的步开始，跳过没有事件的步。每步使用独立采样。'
                : 'From the earliest replayable step. Skips steps without events. Each step uses a separate sample.'
            }
            onClick={training.toggleChain}
          >
            {training.chaining ? (
              <Square size={11} fill="currentColor" />
            ) : (
              <Play size={12} fill="currentColor" />
            )}
            {training.chaining ? (z ? '结束连播' : 'Stop sequence') : z ? '连续回放' : 'Play steps'}
          </button>
        ) : (
          <div className="playback">
            <Icon
              icon={SkipBack}
              label={z ? '回到起点' : 'Start'}
              size={13}
              disabled={!rows.length}
              onClick={() => seek(slice[0]?.ts ?? rows[0].ts)}
            />
            <Icon
              icon={playing ? Pause : Play}
              label={playing ? (z ? '暂停回放' : 'Pause playback') : z ? '回放' : 'Play history'}
              size={14}
              disabled={!rows.length}
              onClick={togglePlay}
            />
            <Select
              label={z ? '回放速度' : 'Playback speed'}
              value={speed}
              items={[0.25, 0.5, 1, 2, 4].map((v) => [v, v + '×'])}
              onChange={(v) => setSpeed(+v)}
            />
          </div>
        )}
        <time className="at-time">{stamp(at ?? rows.at(-1)?.ts)}</time>
        <button
          disabled={!rows.length || !available}
          className={'live-button ' + (at === null && available ? 'realtime' : 'history')}
          onClick={() => seek(null)}
        >
          <Radio size={13} />
          {at != null && !available
            ? z
              ? '本地回放'
              : 'Recording'
            : at === null
              ? available
                ? z
                  ? '实时'
                  : 'Live'
                : z
                  ? '无实时数据'
                  : 'No live sample'
              : z
                ? '返回实时'
                : 'Go live'}
        </button>
        <div className="spacer" />
        {resumeTraining && (
          <button className="resume-training" title={resumeTraining.label} onClick={resumeTraining.open}>
            <Play size={12} fill="currentColor" />
            {z ? '回看训练' : 'Last training'}
          </button>
        )}
        {full ? (
          <Select
            items={options}
            label={z ? '时间区间' : 'Time range'}
            value={range}
            onChange={(v) => setRange(+v)}
          />
        ) : showSteps && training ? (
          <span className="period">
            {training.steps.length}
            {z ? ' 步' : ' steps'}
          </span>
        ) : (
          <span className="period">{z ? '60 秒' : '60 s'}</span>
        )}
        {!showSteps && (
          <div className="save-wrap">
            <Icon
              icon={Download}
              label={z ? '导出可见样本' : 'Export visible samples'}
              onClick={() => setSaving(!saving)}
              disabled={!slice.length}
            />
            {saving && (
              <>
                <div className="dismiss" onClick={() => setSaving(false)} />
                <div className="popup">
                  {(['csv', 'json'] as const).map((f) => (
                    <button
                      key={f}
                      onClick={() => {
                        exportSamples(slice, f)
                        setSaving(false)
                      }}
                    >
                      {f.toUpperCase()}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {!full && (
          <Icon
            icon={expanded ? ChevronDown : ChevronUp}
            label={z ? '展开或折叠' : 'Toggle timeline'}
            onClick={toggle}
          />
        )}
      </div>
      {expanded && (
        <>
          {showSteps && training ? (
            <StepTimeline key={training.key} index={training} z={z} />
          ) : activity && rows.length ? (
            <TrainingActivity {...{ rows, at, selected, lang, select, seek, available }} />
          ) : devices.length ? (
            <div className="tracks">
              <div className="axis">
                {Array.from({ length: 7 }, (_, i) => (
                  <time key={i}>{stamp(start + (width * i) / 6)}</time>
                ))}
              </div>
              <div className={'lanes ' + (!full && devices.length >= 6 ? 'dense' : '')}>
                {devices.map(({ index, lines }) => {
                  const active = selected === index
                  const value = lookup(rows, at ?? end)?.gpus.find((g) => g.index === index)?.util ?? null
                  return (
                    <div key={index} className={'lane ' + (active ? 'active' : '')}>
                      <button onClick={() => select(index)}>
                        <i />
                        GPU {index}
                      </button>
                      <div
                        className="signal"
                        onPointerDown={(e) => {
                          e.currentTarget.setPointerCapture(e.pointerId)
                          select(index)
                          seek(getTs(e))
                        }}
                        onPointerMove={(e) => {
                          const ts = getTs(e)
                          setHover({ ts, index })
                          if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(ts)
                        }}
                        onPointerLeave={() => setHover(undefined)}
                      >
                        <svg viewBox="0 0 1000 24" preserveAspectRatio="none">
                          {lines.map((a, i) => (
                            <path
                              key={i}
                              vectorEffect="non-scaling-stroke"
                              d={a}
                              stroke={i ? 'var(--purple)' : 'var(--teal)'}
                              strokeWidth={i ? 1 : 1.45}
                              fill="none"
                              strokeLinejoin="round"
                              strokeLinecap="round"
                              opacity={i ? 0.78 : 1}
                            />
                          ))}
                        </svg>
                        {(available || at != null) && (
                          <i className="playhead" style={{ left: pos(at ?? end) * 100 + '%' }} />
                        )}
                        {hover && <i className="hoverline" style={{ left: pos(hover.ts) * 100 + '%' }} />}
                      </div>
                      <span>{fmt(available || at != null ? value : null, '%')}</span>
                    </div>
                  )
                })}
              </div>
              {hover && (
                <div className="hint">
                  {stamp(hover.ts)} · GPU {hover.index} · {fmt(pointed?.util, '%')} ·{' '}
                  {pointed?.nvTx != null ? 'NVLink' : 'PCIe'} TX {rate(pointed?.nvTx ?? pointed?.tx)}
                </div>
              )}
            </div>
          ) : (
            <div className="empty">{z ? '此区间暂无采样' : 'No samples in range'}</div>
          )}
        </>
      )}
      {full && (
        <div className="time-note">
          <i /> {z ? '利用率' : 'Utilization'} · 0–100% <i /> TX · NVLink 100 GB/s / PCIe 32 GB/s{' '}
          <span>{z ? '按住曲线拖动定位，缺测处留白' : 'Drag to scrub. Gaps indicate missing data.'}</span>
        </div>
      )}
    </div>
  )
}
