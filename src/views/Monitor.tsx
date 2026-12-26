import { useState } from 'react'
import { ChartSpline, LayoutGrid, Table2 } from 'lucide-react'
import type { GPU, Lang, Num, Sample, ViewProps } from '../types'
import { calendarDay, display } from './metrics'
import { Device, Empty, Source } from './shared'
import Chart from './Chart'

type Props = ViewProps & {
  range?: number
  onRange?: (seconds: number) => void
  onSeek?: (ts: number) => void
}
type View = 'table' | 'cards' | 'chart'
const modes = [
  ['table', Table2, '表格', 'Table'],
  ['cards', LayoutGrid, '详情', 'Details'],
  ['chart', ChartSpline, '曲线对比', 'Compare'],
] as const

function Meter({ value, total = 100, memory = false }: { value: Num; total?: Num; memory?: boolean }) {
  if (value == null || total == null || total <= 0) return null
  const pct = Math.max(0, Math.min(100, (100 * value) / total))
  return (
    <div className="vx-meter">
      <i
        style={{
          width: pct + '%',
          background: memory ? (pct >= 95 ? 'var(--gold)' : 'var(--blue)') : 'var(--teal)',
        }}
      />
    </div>
  )
}
function processes(sample: Sample, gpu: GPU) {
  return sample.processes?.filter((p) => p.gpu === gpu.index)
}
function capacity(g: GPU) {
  return display(g.memUsed, 1) + ' / ' + display(g.memTotal, 1)
}
function pair(a: Num, b: Num, precision = 1) {
  return display(a, precision) + ' / ' + display(b, precision)
}
function description(gpu: GPU, lang: Lang) {
  return gpu.vendor === 'Ascend' ? 'AICore' : lang === 'zh' ? '利用率' : 'Utilization'
}
function shortId(uuid: string | null) {
  if (!uuid) return '—'
  return uuid.length > 15 ? uuid.slice(0, 8) + '…' + uuid.slice(-6) : uuid
}

function DeviceTable({ sample, lang, onFocus, selected }: Props & { sample: Sample }) {
  const z = lang === 'zh'
  const columns = [
    [z ? '设备' : 'Device', ''],
    [z ? '型号' : 'Model', 'UUID'],
    [description(sample.gpus[0], lang), '%'],
    [z ? '显存' : 'Memory', 'MiB'],
    [z ? '显存活动' : 'Mem. activity', '%'],
    [z ? '温度' : 'Temp', '°C'],
    [z ? '功耗 / 上限' : 'Power / Limit', 'W'],
    [z ? '核心 / 显存' : 'Core / Memory', 'MHz'],
    ['PCIe RX / TX', 'MB/s'],
    [z ? '进程' : 'Processes', 'ECC'],
  ]
  const labels = columns.map(([name, unit]) => (unit ? name + ' · ' + unit : name))
  return (
    <div className="vx-scroll">
      <table className="vx-table vx-gpus">
        <thead>
          <tr>
            {columns.map(([name, unit]) => (
              <th key={name}>
                {name}
                {unit && <small>{unit}</small>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sample.gpus.map((g) => {
            const running = processes(sample, g)
            return (
              <tr key={g.index} data-selected={selected === g.index}>
                <td data-label={labels[0]}>
                  <Device gpu={g} lang={lang} onFocus={onFocus} />
                </td>
                <td data-label={labels[1]} className="vx-copy" title={g.name + (g.uuid ? '\n' + g.uuid : '')}>
                  {g.name}
                  <small>{shortId(g.uuid)}</small>
                </td>
                <td data-label={labels[2]}>
                  {display(g.util, 1)}
                  <Meter value={g.util} />
                </td>
                <td data-label={labels[3]}>
                  {capacity(g)}
                  <Meter value={g.memUsed} total={g.memTotal} memory />
                </td>
                <td data-label={labels[4]}>{display(g.memUtil, 1)}</td>
                <td data-label={labels[5]}>{display(g.temp, 1)}</td>
                <td data-label={labels[6]}>{pair(g.power, g.powerLimit)}</td>
                <td data-label={labels[7]}>{pair(g.clock, g.memClock, 0)}</td>
                <td data-label={labels[8]}>{pair(g.rx, g.tx, 2)}</td>
                <td data-label={labels[9]} title={running?.map((p) => p.pid + ' · ' + p.name).join('\n')}>
                  {running?.length ?? '—'}
                  <small>{display(g.ecc)}</small>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function Details({ sample, lang, selected, onFocus }: Props & { sample: Sample }) {
  const z = lang === 'zh'
  return (
    <div className="vx-cards" data-count={sample.gpus.length}>
      {sample.gpus.map((g) => {
        const running = processes(sample, g)
        return (
          <article className="vx-card" key={g.index} data-selected={selected === g.index}>
            <div className="vx-identity">
              <Device gpu={g} lang={lang} onFocus={onFocus} />
              <h3>{g.name}</h3>
            </div>
            <div className="vx-uuid">{g.uuid ?? 'UUID —'}</div>
            <dl>
              <div>
                <dt>{description(g, lang)}</dt>
                <dd>{display(g.util, 1)} %</dd>
              </div>
              <Meter value={g.util} />
              <div>
                <dt>{z ? '显存用量' : 'Memory'}</dt>
                <dd>{capacity(g)} MiB</dd>
              </div>
              <Meter value={g.memUsed} total={g.memTotal} memory />
              <div>
                <dt>{z ? '显存活动' : 'Memory activity'}</dt>
                <dd>{display(g.memUtil, 1)} %</dd>
              </div>
              <div>
                <dt>{z ? '温度' : 'Temperature'}</dt>
                <dd>{display(g.temp, 1)} °C</dd>
              </div>
              <div>
                <dt>{z ? '功耗 / 上限' : 'Power / Limit'}</dt>
                <dd>{pair(g.power, g.powerLimit, 2)} W</dd>
              </div>
              <div>
                <dt>{z ? '核心 / 显存' : 'Core / Memory'}</dt>
                <dd>{pair(g.clock, g.memClock)} MHz</dd>
              </div>
              <div>
                <dt>PCIe RX / TX</dt>
                <dd>{pair(g.rx, g.tx, 3)} MB/s</dd>
              </div>
              <div>
                <dt>NVLink RX / TX</dt>
                <dd>{pair(g.nvRx, g.nvTx, 3)} MB/s</dd>
              </div>
              <div>
                <dt>ECC</dt>
                <dd>{display(g.ecc)}</dd>
              </div>
              {g.pcie && (
                <div>
                  <dt>PCIe</dt>
                  <dd>{g.pcie}</dd>
                </div>
              )}
              {g.bus && (
                <div>
                  <dt>Bus ID</dt>
                  <dd>{g.bus}</dd>
                </div>
              )}
              {g.mig && (
                <div>
                  <dt>MIG</dt>
                  <dd>{g.mig}</dd>
                </div>
              )}
              <div>
                <dt>{z ? '计算进程' : 'Compute processes'}</dt>
                <dd>{running?.length ?? '—'}</dd>
              </div>
            </dl>
            {running?.map((p) => (
              <div className="vx-task" key={p.pid}>
                <span>
                  {p.pid} · {p.name}
                </span>
                {display(p.memory, 1)} MiB
              </div>
            ))}
          </article>
        )
      })}
    </div>
  )
}

export default function Monitor(props: Props) {
  const { sample, lang, history, onRange, range } = props
  const z = lang === 'zh'
  const [mode, setMode] = useState<View>('table')
  if (!sample?.gpus.length)
    return <Empty text={z ? '当前时间没有设备样本' : 'No device sample at this time'} />
  return (
    <section className="vx-root vx-monitor">
      <div className="vx-header">
        <h2>
          {z ? '设备监控' : 'Device monitor'} <span>{sample.gpus.length}</span>
        </h2>
        <div className="vx-segment">
          {modes.map(([key, Icon, zh, en]) => (
            <button type="button" key={key} aria-pressed={mode === key} onClick={() => setMode(key)}>
              <Icon size={14} />
              {z ? zh : en}
            </button>
          ))}
        </div>
        <div className="vx-source">
          <time>{calendarDay(sample.ts)}</time>
          <Source sample={sample} />
        </div>
      </div>
      {mode === 'table' && <DeviceTable {...props} sample={sample} />}
      {mode === 'cards' && <Details {...props} sample={sample} />}
      <Chart
        key={sample.host}
        lang={lang}
        sample={sample}
        history={history}
        expanded={mode === 'chart'}
        inactive={mode === 'cards'}
        range={range}
        onRange={onRange}
        onSeek={props.onSeek}
      />
    </section>
  )
}
