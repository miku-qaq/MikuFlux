import { useMemo, useState, type ComponentProps } from 'react'
import { Box, Workflow, Crosshair, Focus, RotateCcw } from 'lucide-react'
import TraceScene from '../twin/TraceScene'
import Twin from '../twin/Twin'
import { phaseAt } from './traceSteps'
import type { PhaseMark, Sample, Lang, Link, CameraAction } from '../types'
import { useTheme } from '../theme'
import { fmt, gib, stamp } from '../model'
import { sameHostSampleIndex, deviceAtSample, type Timing } from './liveTrace'
import type { Span } from './traceParser'
import './correlated-scene.css'

type Overlay = ComponentProps<typeof TraceScene> & {
  timing?: Timing
  origin: number
  spans: Span[]
  animate: boolean
}

const noop = () => {}
function Board({
  mark,
  sample,
  lang,
  reduced,
  animate,
  match,
}: {
  sample: Sample
  lang: Lang
  reduced: boolean
  animate: boolean
  mark?: PhaseMark
  match?: number
}) {
  const theme = useTheme()
  const z = lang === 'zh'
  const [manual, choose] = useState<number | null | undefined>()
  const selected = manual === undefined ? (match ?? null) : manual
  const [selectedLink, setLink] = useState<Link>()
  const link =
    selectedLink &&
    sample.links.find(
      (l) => l.from === selectedLink.from && l.to === selectedLink.to && l.kind === selectedLink.kind,
    )
  const [focused, focus] = useState(false)
  const [camera, move] = useState<{ action: CameraAction; id: number }>({ action: 'isometric', id: 0 })
  const select = (id: number | null, close = false) => {
    choose(id)
    setLink(undefined)
    focus(close && id != null)
    if (close || focused) move((old) => ({ action: close ? 'focus' : 'reset', id: old.id + 1 }))
  }
  const find = () => {
    choose(undefined)
    setLink(undefined)
    focus(false)
    move((old) => ({ action: 'reset', id: old.id + 1 }))
  }
  const shown = sample.gpus.find((g) => g.index === selected)
  return (
    <div className="cs-board">
      <Twin
        phaseMark={shown?.index === match ? mark : undefined}
        theme={theme}
        lang={lang}
        sample={sample}
        hosts={[]}
        cluster={false}
        selected={shown?.index ?? null}
        focused={focused && !!shown}
        onSelect={select}
        onHost={noop}
        onLink={setLink}
        orbit={false}
        ortho={false}
        camera={camera}
        onFps={noop}
        settings={{ animate: animate && !reduced, quality: 'balanced', reduced, glow: true, shadows: true }}
      />
      <div className="cs-tools">
        {manual !== undefined && (
          <button onClick={find}>
            <Crosshair size={13} />
            {z ? '跟随事件' : 'Follow events'}
          </button>
        )}
        <button
          disabled={!shown}
          onClick={() => (focused ? find() : select(selected, true))}
          title={z ? '聚焦或复位' : 'Focus or reset'}
        >
          {focused ? <RotateCcw size={14} /> : <Focus size={14} />}
        </button>
      </div>
      <div className="cs-footer">
        {link ? (
          <button onClick={() => setLink(undefined)}>
            GPU {link.from} ↔ {link.to} · {link.kind} · {z ? '可达关系' : 'Connectivity'} ×
          </button>
        ) : shown ? (
          <span>
            {shown.vendor === 'Ascend' ? 'NPU' : 'GPU'} {shown.index} · {shown.name} · {z ? '显存' : 'Memory'}{' '}
            {gib(shown.memUsed)} / {gib(shown.memTotal)} GiB · {fmt(shown.power, ' W')}
          </span>
        ) : (
          <span>
            {manual === null
              ? z
                ? '查看整机'
                : 'Viewing all devices'
              : z
                ? '整机采样 · 无唯一匹配设备'
                : 'Host sample · No unique device match'}
          </span>
        )}
      </div>
    </div>
  )
}

// Render the host frame and the measured intervals side by side. Utilization
// never controls the current model phase, and trace marks never drive die activity.
export default function CorrelatedScene({ timing, origin, spans, animate, ...props }: Overlay) {
  const { lang, reduced, cursor, inspect } = props
  const z = lang === 'zh'
  const [showBoard, setBoard] = useState(true)
  const index = useMemo(
    () => timing && sameHostSampleIndex(timing.samples, timing.host),
    [timing?.samples, timing?.host],
  )
  const us = origin + cursor
  const row = index?.(us)
  const device =
    row &&
    deviceAtSample(
      row,
      spans.map((s) => s.device),
    )
  const matched = row?.gpus.find((g) => g.index === device)
  if (!timing?.samples.length) return <TraceScene {...props} />
  const active = spans.slice(-6).reverse()
  return (
    <section className="correlated-scene">
      <div className="cs-head">
        <div className="cs-picker">
          <button aria-pressed={showBoard} onClick={() => setBoard(true)}>
            <Box size={14} />
            {z ? '硬件孪生' : 'Hardware twin'}
          </button>
          <button aria-pressed={!showBoard} onClick={() => setBoard(false)}>
            <Workflow size={14} />
            {z ? '算子分组' : 'Event groups'}
          </button>
        </div>
        <span>{timing.locate ? timing.host : z ? '联合记录 · 离线' : 'Offline capture'}</span>
        {row?.remoteTs != null && showBoard && (
          <time>
            {z ? '采样' : 'Sample'} {stamp(row.remoteTs)} · {z ? '早' : '−'}{' '}
            {Math.round(us / 1000 - row.remoteTs)} ms
          </time>
        )}
      </div>
      {showBoard ? (
        <div className="cs-content">
          {row?.gpus.length ? (
            <Board
              sample={row}
              key={JSON.stringify([row.host, row.gpus.map((g) => [g.index, g.uuid])])}
              lang={lang}
              animate={animate}
              reduced={reduced}
              match={device}
              mark={phaseAt(spans, device, cursor)}
            />
          ) : (
            <div className="cs-missing">
              <Box size={24} />
              {z ? '此刻无有效硬件采样' : 'No valid hardware sample here'}
            </div>
          )}
          <div className="cs-events">
            <h4>
              <i />
              {z ? '当前事件' : 'At cursor'}{' '}
              <time>
                {stamp(us / 1000)}.{String(Math.floor(us / 1000) % 1000).padStart(3, '0')}
              </time>
            </h4>
            {matched && (
              <div className="cs-match">
                GPU {matched.index} · UUID {z ? '匹配' : 'match'}
                <strong>{fmt(matched.util, '%')}</strong>
              </div>
            )}
            <div className="cs-stack">
              {active.map((e, i) => (
                <button key={i} onClick={() => inspect(e)} data-kind={e.kind} title={e.name}>
                  <span>{e.name}</span>
                  <small>
                    {[
                      e.step && 'Step ' + e.step,
                      e.rank && 'R' + e.rank,
                      e.module,
                      e.kernel ? 'kernel' : undefined,
                    ]
                      .filter(Boolean)
                      .join(' · ') || e.category}
                  </small>
                  <i
                    style={{
                      width: Math.min(100, Math.max(0, (100 * (cursor - e.start)) / (e.end - e.start))) + '%',
                    }}
                  />
                </button>
              ))}
              {!active.length && <span>{z ? '没有覆盖指针的区间' : 'No interval at cursor'}</span>}
            </div>
            <small>
              {z
                ? '整卡利用率来自采样。卡片外圈显示追踪阶段进度。'
                : 'Load is sampled. The outline shows progress in the recorded phase.'}
            </small>
          </div>
        </div>
      ) : (
        <TraceScene {...props} />
      )}
    </section>
  )
}
