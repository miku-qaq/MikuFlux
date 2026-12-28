import { HardwareModels, LogicInspector } from './twin/LogicInspector'
import { modelName } from './deviceNames'
import type { Job } from './views/jobs'
import { HardwareTree } from './twin/HardwareTree'
import { useId, type ReactNode } from 'react'
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  Box,
  ChevronRight,
  Cpu,
  Focus,
  MemoryStick,
  PanelRightClose,
  Thermometer,
  Zap,
  Network,
  Layers,
  Clock3,
  HardDrive,
  Copy,
} from 'lucide-react'
import type { Host, Lang, Link, Metric, Num, Sample } from './types'
import { fmt, gib, percent, rate, summary, stamp } from './model'
import { HostMetrics, Icon, Meter, SourceLine } from './ui'
import LoadPulse from './views/LoadPulse'

function Spark({
  history,
  id,
  metric,
  color,
  max,
}: {
  history: Sample[]
  id: number
  metric: Metric
  color: string
  max: number
}) {
  const gradient = useId().replace(/:/g, '')
  const rows = history.slice(-65)
  const right = rows.at(-1)?.ts ?? 0
  const span = Math.max(60000, (rows.at(-1)?.interval ?? 1) * 60000)
  const parts: string[][] = []
  let prev = 0
  for (const s of rows) {
    const v = s.gpus.find((g) => g.index === id)?.[metric]
    if (v == null || s.ts < right - span) {
      prev = 0
      continue
    }
    if (!prev || s.ts - prev > s.interval * 1500) parts.push([])
    parts
      .at(-1)!
      .push(
        (((s.ts - right + span) * 240) / span).toFixed(2) + ',' + Math.max(1, 36 - (34 * v) / max).toFixed(2),
      )
    prev = s.ts
  }
  return (
    <svg aria-hidden className="spark" viewBox="0 0 240 40" preserveAspectRatio="none">
      <defs>
        <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
          <stop stopColor={color} stopOpacity=".27" />
          <stop offset="1" stopColor={color} stopOpacity=".015" />
        </linearGradient>
      </defs>
      {[8, 22, 36].map((y) => (
        <path key={y} d={'M0 ' + y + 'h240'} stroke="var(--line)" strokeDasharray="2 4" />
      ))}
      {parts.map((a, k) => (
        <g key={k}>
          <path fill={'url(#' + gradient + ')'} d={'M' + a.join('L') + 'V40 H' + a[0].split(',')[0] + 'Z'} />
          <path d={'M' + a.join('L')} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
        </g>
      ))}
    </svg>
  )
}
function Row({ name, children }: { name: ReactNode; children: ReactNode }) {
  return (
    <div className="detail-row">
      <span>{name}</span>
      <b>{children}</b>
    </div>
  )
}
function Flow({ title, rx, tx }: { title: string; rx?: Num; tx?: Num }) {
  return (
    <div className="flow-row">
      <span>{title}</span>
      <span title="RX">
        <ArrowDownLeft size={13} />
        {rate(rx)}
      </span>
      <span title="TX">
        <ArrowUpRight size={13} />
        {rate(tx)}
      </span>
    </div>
  )
}
function NodeStats({ s, z }: { s: Sample; z: boolean }) {
  const sys = s.system
  return (
    <>
      <section>
        <h4>
          <Cpu />
          {z ? '主机资源' : 'System'}
        </h4>
        <Row name={(sys?.cores ?? '—') + (z ? ' 个逻辑处理器' : ' logical CPUs')}>{fmt(sys?.cpu, '%')}</Row>
        <Meter value={sys?.cpu ?? null} />
        <Row name={z ? '内存' : 'Memory'}>
          {gib(sys?.memUsed)} / {gib(sys?.memTotal)} GiB
        </Row>
        <Meter value={percent(sys?.memUsed, sys?.memTotal)} color="var(--blue)" />
        <Row name="Swap">
          {gib(sys?.swapUsed)} / {gib(sys?.swapTotal)} GiB
        </Row>
        <Row
          name={
            <>
              <HardDrive />
              {z ? '根分区' : 'Root'}
            </>
          }
        >
          {fmt(sys?.diskUsed, '', 1)} / {fmt(sys?.diskTotal, ' GiB', 1)}
        </Row>
        <Row name={z ? '读 / 写' : 'Read / Write'}>
          {rate(sys?.read)} / {rate(sys?.write)}
        </Row>
        <Flow title="NIC" rx={sys?.netRx} tx={sys?.netTx} />
        <Row name="Load · 1 min">{fmt(sys?.load, '', 2)}</Row>
        <Row
          name={
            <>
              <Clock3 />
              {z ? '运行时长' : 'Uptime'}
            </>
          }
        >
          {sys?.uptime != null ? fmt(sys.uptime / 3600, ' h', 1) : '—'}
        </Row>
        <Row name={z ? '系统采样' : 'System sample'}>{stamp(sys?.ts)}</Row>
      </section>
      {!!s.links.length && (
        <section>
          <h4>
            <Network />
            {z ? '拓扑可达性' : 'Connectivity'}
          </h4>
          {s.links.map((l) => (
            <Row key={l.from + '-' + l.to} name={'GPU ' + l.from + ' ↔ ' + l.to}>
              {l.kind}
            </Row>
          ))}
        </section>
      )}
    </>
  )
}
interface Props {
  logical?: boolean
  onJob?: (job: Job) => void
  s?: Sample
  hosts: Host[]
  selected: number | null
  link?: Link
  history: Sample[]
  lang: Lang
  cluster: boolean
  focused: boolean
  focus: () => void
  close: () => void
  processes: () => void
  select: (id: number) => void
  pick: (h: string) => void
  onSeek: (time: number) => void
}
export default function Inspector({
  logical,
  onJob,
  s,
  hosts,
  selected,
  link,
  history,
  lang,
  cluster,
  focused,
  focus,
  close,
  processes,
  select,
  pick,
  onSeek,
}: Props) {
  const z = lang === 'zh'
  const g = s?.gpus.find((g) => g.index === selected)
  const running = !logical ? s?.processes?.filter((p) => p.gpu === selected) : undefined
  const capacity = percent(g?.memUsed, g?.memTotal)
  const blue = (capacity ?? 0) > 94 ? 'var(--gold)' : 'var(--blue)'
  const title = cluster
    ? z
      ? '集群'
      : 'Cluster'
    : link
      ? z
        ? '链路'
        : 'Link'
      : g
        ? (g.vendor === 'Ascend' ? 'NPU ' : 'GPU ') + g.index
        : s?.host
  return (
    <aside className="inspector">
      <header className="right-head">
        <span>{z ? '检查器' : 'Inspector'}</span>
        <Icon icon={PanelRightClose} label={z ? '收起检查器' : 'Collapse inspector'} onClick={close} />
      </header>
      <div className="details" key={title}>
        {cluster ? (
          <section>
            <h4>
              <Layers />
              {z ? '节点' : 'Nodes'} · {hosts.length}
            </h4>
            {hosts.map((h) => (
              <button className="node-row" key={h.name} onClick={() => pick(h.name)}>
                <span>
                  <i className={'dot ' + h.status} />
                  {h.name}
                  <ChevronRight size={14} />
                </span>
                {h.sample ? (
                  <>
                    <HostMetrics h={h} lang={lang} />
                    <Meter value={summary(h.sample).mem} color="var(--blue)" />
                  </>
                ) : null}
              </button>
            ))}
          </section>
        ) : !s ? (
          <div className="empty">{z ? '暂无样本' : 'No samples'}</div>
        ) : (
          <>
            {link ? (
              <section>
                <h4>
                  <Network />
                  {link.kind}
                </h4>
                <Row name={'GPU ' + link.from + ' → ' + link.to}>{rate(link.forward)}</Row>
                <Row name={'GPU ' + link.to + ' → ' + link.from}>{rate(link.reverse)}</Row>
                <p>
                  {z
                    ? '只有确认了端点的计数器才表示链路吞吐。可达性不代表正在传输。'
                    : 'Connectivity alone does not imply traffic.'}
                </p>
              </section>
            ) : g ? (
              <>
                <section className="identity">
                  <div className="gpu-title">
                    <Box size={18} />
                    {title}
                    <i className={g.util == null && g.memUsed == null ? 'dot stale' : 'dot online'} />
                    <Icon
                      icon={Focus}
                      label={focused ? (z ? '返回主机' : 'Back to server') : z ? '聚焦' : 'Focus'}
                      onClick={focus}
                      active={focused}
                    />
                  </div>
                  <div className="model-name mf-device-model">
                    {modelName(g.name) || (z ? '型号未采集' : 'Model unavailable')}
                  </div>
                  <div className="uuid" title={g.uuid ?? ''}>
                    <span>{g.uuid ?? g.bus ?? '—'}</span>
                    {g.uuid && (
                      <Icon
                        icon={Copy}
                        label={z ? '复制 UUID' : 'Copy UUID'}
                        size={12}
                        onClick={() => copyId(g.uuid!)}
                      />
                    )}
                  </div>
                  <HardwareModels sample={s} zh={z} cpuOnly />
                </section>
                {logical && (
                  <LogicInspector sample={s} device={g.index} zh={z} {...{ select, processes, onJob }} />
                )}
                <HardwareTree sample={s} zh={z} choose={select} device={g.index} />
                <section className="plots">
                  <div className="metric">
                    <span>
                      <Activity />
                      {g.vendor === 'Ascend' ? 'AICore' : z ? 'GPU 利用率' : 'GPU utilization'}
                    </span>
                    <strong>
                      {fmt(g.util)}
                      <em>%</em>
                    </strong>
                  </div>
                  <Spark history={history} id={g.index} metric="util" color="var(--teal)" max={100} />
                  <div className="metric">
                    <span>
                      <MemoryStick />
                      {z ? '显存使用' : 'Memory'}
                    </span>
                    <strong style={{ color: blue }} title={fmt(capacity, '%', 1)}>
                      {gib(g.memUsed)}
                      <em> / {gib(g.memTotal)} GiB</em>
                    </strong>
                  </div>
                  <Spark history={history} id={g.index} metric="memUsed" color={blue} max={g.memTotal || 1} />
                  <Row name={z ? '显存活动' : 'Memory activity'}>{fmt(g.memUtil, '%')}</Row>
                </section>
                <LoadPulse
                  key={JSON.stringify([s.host, s.demo, g.index, g.uuid, g.bus, g.name])}
                  sample={s}
                  gpu={g}
                  history={history}
                  lang={lang}
                  onSeek={onSeek}
                />
                <section>
                  <Row
                    name={
                      <>
                        <Thermometer />
                        {z ? '温度' : 'Temperature'}
                      </>
                    }
                  >
                    <span style={{ color: (g.temp ?? 0) >= 85 ? 'var(--red)' : undefined }}>
                      {fmt(g.temp, ' °C')}
                    </span>
                  </Row>
                  <Row
                    name={
                      <>
                        <Zap />
                        {z ? '功耗' : 'Power'}
                      </>
                    }
                  >
                    {fmt(g.power)} <small>/ {fmt(g.powerLimit)} W</small>
                  </Row>
                  <Row
                    name={
                      <>
                        <Cpu />
                        {z ? '核心频率' : 'Core clock'}
                      </>
                    }
                  >
                    {fmt(g.clock, ' MHz')}
                  </Row>
                  <Row
                    name={
                      <>
                        <MemoryStick />
                        {z ? '显存频率' : 'Memory clock'}
                      </>
                    }
                  >
                    {fmt(g.memClock, ' MHz')}
                  </Row>
                </section>
                <section>
                  <h4>
                    <Network />
                    {z ? '传输' : 'Transfers'}
                    <small>{g.pcie}</small>
                  </h4>
                  <Flow title="PCIe" rx={g.rx} tx={g.tx} />
                  {g.vendor === 'NVIDIA' && <Flow title="NVLink" rx={g.nvRx} tx={g.nvTx} />}
                </section>
                {!logical && (
                  <section>
                    <button className="heading" onClick={processes}>
                      {z ? '进程' : 'Processes'}
                      <span>{running?.length ?? '—'}</span>
                      <ChevronRight />
                    </button>
                    {running?.slice(0, 5).map((p) => (
                      <Row
                        key={p.pid}
                        name={
                          <>
                            <span
                              title={
                                p.framework
                                  ? z
                                    ? '来自可见线程名，无法据此确定训练阶段'
                                    : 'Thread marker only. Training phase unknown.'
                                  : p.name
                              }
                            >
                              {p.framework === 'pytorch-autograd'
                                ? 'PyTorch · Autograd'
                                : p.framework
                                  ? 'PyTorch'
                                  : p.name}
                            </span>{' '}
                            <small>{p.pid}</small>
                          </>
                        }
                      >
                        {gib(p.memory)} GiB
                      </Row>
                    ))}
                  </section>
                )}
              </>
            ) : (
              <>
                {logical ? (
                  <LogicInspector sample={s} zh={z} {...{ select, processes, onJob }} />
                ) : (
                  <section>
                    <h4>
                      <Box />
                      {s.host}
                    </h4>
                    <HardwareModels sample={s} zh={z} />
                    {s.gpus.map((g) => (
                      <button className="node-row" key={g.index} onClick={() => select(g.index)}>
                        <Row name={(g.vendor === 'Ascend' ? 'NPU ' : 'GPU ') + g.index}>
                          {fmt(g.util, '%')} · {gib(g.memUsed)} GiB
                        </Row>
                        <Meter value={g.util} />
                      </button>
                    ))}
                  </section>
                )}
                <HardwareTree sample={s} zh={z} choose={select} />
                <NodeStats s={s} z={z} />
              </>
            )}
            <section>
              <SourceLine s={s} lang={lang} />
              {s.note && <p>{s.note}</p>}
              <p>
                {z
                  ? '计算阵列为利用率映射，不能推断 SM 占用率或内核位置。'
                  : 'Illustrative utilization mapping. Does not measure SM occupancy or kernel location.'}
              </p>
            </section>
          </>
        )}
      </div>
    </aside>
  )
}
async function copyId(value: string) {
  try {
    await navigator.clipboard.writeText(value)
  } catch {
    const el = document.createElement('textarea')
    el.value = value
    document.body.append(el)
    el.select()
    document.execCommand('copy')
    el.remove()
  }
}
