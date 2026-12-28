import { Cable, GitFork, HardDrive, MapPin } from 'lucide-react'
import { hardware, type Endpoint } from './hardware'
import type { Sample } from '../types'
import './hardware.css'

type Props = { sample: Sample; zh: boolean; choose: (index: number) => void; device?: number }
function affinity(entry: Endpoint, zh: boolean) {
  if (entry.node == null) return zh ? '亲和性未知' : 'Unknown affinity'
  return 'NUMA ' + entry.node + ' · ' + (entry.gpu.numaSource === 'sysfs' ? 'sysfs' : 'topo -m')
}

export function HardwareTree({ sample, zh, device, choose }: Props) {
  const plan = hardware(sample)
  if (!plan.measured) return null
  const endpoints = device == null ? plan.ordered : plan.entries.filter((e) => e.gpu.index === device)
  if (!endpoints.length) return null
  return (
    <section className="mf-hardware">
      <h4>
        <GitFork />
        {zh ? 'PCIe 层级' : 'PCIe hierarchy'}
        {device == null && (
          <small>
            {plan.roots.size || '—'} {zh ? '根总线' : plan.roots.size === 1 ? 'root' : 'roots'}
          </small>
        )}
      </h4>
      <div className="mf-buses">
        {endpoints.map((entry, i) => {
          const { gpu, root, path, bus } = entry
          const prev = endpoints[i - 1]
          const newNode = !prev || entry.node !== prev.node || entry.gpu.numaSource !== prev.gpu.numaSource
          const newRoot = newNode || prev?.root !== root
          let shared = 0
          if (!newRoot && path && prev.path)
            while (shared < path.length && path[shared] === prev.path[shared]) shared++
          return (
            <div key={gpu.index}>
              {newNode && (
                <div className="mf-bus-local">
                  <MapPin size={12} />
                  {affinity(entry, zh)}
                </div>
              )}
              {newRoot && (
                <div className="mf-bus-root">
                  <Cable size={12} />
                  {root ? 'PCI ' + root : zh ? '上游路径未知' : 'Upstream path unknown'}
                </div>
              )}
              {path?.slice(shared).map((b, j) => (
                <div
                  key={b}
                  className="mf-bus-bridge"
                  style={{ paddingLeft: 10 + Math.min(j + shared, 5) * 9 }}
                >
                  <GitFork size={12} />
                  {zh ? '桥' : 'Bridge'} {b}
                </div>
              ))}
              <div className="mf-bus-leaf" style={{ marginLeft: Math.min(path?.length ?? 0, 5) * 9 }}>
                <button onClick={() => choose(gpu.index)} type="button" title={gpu.name}>
                  <HardDrive size={13} />
                  <b>GPU {gpu.index}</b>
                  <span>{bus ?? '—'}</span>
                </button>
              </div>
              {device != null && path?.length === 0 && (
                <p>{zh ? '系统中直接挂在根总线。' : 'Direct root attachment as reported by the OS.'}</p>
              )}
            </div>
          )
        })}
      </div>
      <p>
        {zh
          ? '系统可见的总线关系。卡位与走线为示意。'
          : 'OS-reported hierarchy. Slot positions and wiring are illustrative.'}
      </p>
    </section>
  )
}
