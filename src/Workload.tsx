import { Activity, Workflow } from 'lucide-react'
import { fmt, summary } from './model'
import type { Lang, Sample } from './types'

export default function Workload({
  sample,
  lang,
  inspect,
  trace,
}: {
  sample: Sample
  lang: Lang
  inspect: () => void
  trace: () => void
}) {
  const z = lang === 'zh'
  const p = sample.processes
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
        <span className="workload-avg">
          {z ? '平均' : 'Avg'} <strong>{fmt(summary(sample).util, '%')}</strong>
        </span>
      </button>
      <button
        className="trace-shortcut"
        onClick={trace}
        title={
          z ? '导入本地 PyTorch Profiler / Chrome Trace' : 'Open a local PyTorch Profiler or Chrome trace'
        }
      >
        <Workflow size={14} />
        {z ? '算子追踪' : 'Trace'}
      </button>
    </div>
  )
}
