import { Layers3, Activity, Workflow, Focus } from 'lucide-react'
import { fmt, summary, torchDevice } from './model'
import type { Lang, Sample } from './types'

export default function Workload({
  sample,
  lang,
  inspect,
  trace,
  focus,
  showJob,
}: {
  sample: Sample
  lang: Lang
  inspect: () => void
  trace: () => void
  showJob?: () => void
  focus: (index: number) => void
}) {
  const z = lang === 'zh'
  const p = sample.processes
  const card = torchDevice(sample)
  const count = p == null ? '—' : new Set(p.map((proc) => proc.pid)).size
  const torch = new Set(p?.filter((proc) => proc.framework).map((proc) => proc.pid))
  const autograd = p?.some((proc) => proc.framework === 'pytorch-autograd')
  const detail = torch.size
    ? z
      ? `${torch.size} 个进程有 PyTorch 线程特征${autograd ? '，包括自动求导线程' : ''}。训练阶段需查看 Trace。`
      : `${torch.size} processes with PyTorch thread markers${autograd ? ' including autograd' : ''}. See a trace for training phases.`
    : z
      ? '当前采样的设备利用率均值与可见进程数。训练阶段需查看 Trace。'
      : 'Mean reported device utilization and visible processes. See a trace for training phases.'
  return (
    <div className="workload">
      <button onClick={inspect} title={detail + ' · ' + sample.source}>
        <Activity size={15} />
        <b>{torch.size ? 'PyTorch' : z ? '设备负载' : 'Workload'}</b>
        <span>
          {torch.size || count} {z ? '进程' : 'processes'}
        </span>
        {!card && (
          <span className="workload-avg">
            {z ? '平均' : 'Avg'} <strong>{fmt(summary(sample).util, '%')}</strong>
          </span>
        )}
      </button>
      {card && (
        <button
          className="workload-device"
          title={
            z
              ? '聚焦有 PyTorch 进程的设备 · 百分比为整卡利用率'
              : 'Focus device with PyTorch processes · whole device utilization'
          }
          onClick={() => focus(card.index)}
        >
          <Focus size={13} />
          {card.vendor === 'NVIDIA' ? 'GPU' : 'NPU'} {card.index} <strong>{fmt(card.util, '%')}</strong>
        </button>
      )}
      {showJob && (
        <button
          className="job-shortcut"
          onClick={showJob}
          title={z ? '按进程查看活动和模型信息' : 'Inspect task activity and model information'}
        >
          <Layers3 size={14} />
          {z ? '任务孪生' : 'Job twin'}
        </button>
      )}
      <button
        className="trace-shortcut"
        onClick={trace}
        title={z ? '导入已有训练记录或订阅远程事件' : 'Import a trace or subscribe to a remote stream'}
      >
        <Workflow size={14} />
        {z ? '算子追踪' : 'Trace'}
      </button>
    </div>
  )
}
