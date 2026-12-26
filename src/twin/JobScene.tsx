import { useLayoutEffect, useRef, useState } from 'react'
import { Cpu, Grid3X3, Layers3, Minus, Plus, RotateCcw } from 'lucide-react'
import type { Lang } from '../types'
import { fmt, gib } from '../model'
import { studio } from './palette'
import { jobStage, type JobFrame } from './jobStage'
import { layerCount, maxSheets, processSM } from './jobLayers'
import './jobScene.css'

export default function JobScene(props: JobFrame & { lang: Lang }) {
  const { gpu, job, lang, theme } = props
  const z = lang === 'zh'
  const holder = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const stage = useRef<ReturnType<typeof jobStage> | null>(null)
  const [failed, fail] = useState(false)
  const layers = layerCount(job.layers)
  const sheets = Math.min(layers ?? 1, maxSheets)
  const sampled = layers != null && layers > maxSheets
  const detail =
    gpu.vendor === 'Ascend'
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
      stage.current = jobStage(holder.current!, props, tags, () => fail(true))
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
    stage.current?.sync(props)
  }, [gpu, job, theme, lang, props.animate, props.reduced])
  const sm = processSM(gpu, job.sm)
  return (
    <div
      ref={root}
      className="mf-job-scene"
      style={{ background: studio[theme].backdrop }}
      data-layers={layers ? sheets : undefined}
    >
      <div className="mf-js-canvas" ref={holder} aria-label={detail} role="img" />
      {!failed ? (
        <>
          <svg aria-hidden className="mf-js-leads">
            {['process', 'device'].map((id) => (
              <g key={id} className={'mf-js-' + id + '-lead'}>
                <path fill="none" />
                <circle r="2.35" />
              </g>
            ))}
          </svg>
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
                onClick={() => stage.current?.control(action)}
              >
                <Icon size={14} />
              </button>
            ))}
          </div>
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
                ? layers + ' 层' + (sampled ? ' · 抽样 ' + sheets + ' 片' : ' · 结构示意')
                : layers +
                  (layers === 1 ? ' layer · ' : ' layers · ') +
                  (sampled ? sheets + ' shown' : 'schematic')
              : z
                ? '进程阵列'
                : 'Process array'}
          </b>
        </div>
        <div>
          {gpu.vendor === 'Ascend' ? (z ? '进程活动' : 'Activity') : z ? '进程 SM' : 'Process SM'}
          <strong data-off={sm == null}>{fmt(sm, '%')}</strong>
        </div>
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
