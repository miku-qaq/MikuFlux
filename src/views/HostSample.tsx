import { useMemo } from 'react'
import { Box, ArrowUpRight } from 'lucide-react'
import { deviceAtSample, sameHostSampleIndex, type Timing } from './liveTrace'
import type { Lang } from '../types'
export default function HostSample({
  source,
  us,
  lang,
  devices,
}: {
  source: Timing
  us: number
  lang: Lang
  devices: string[]
}) {
  const z = lang === 'zh'
  const lookup = useMemo(
    () => sameHostSampleIndex(source.samples, source.host),
    [source.host, source.samples],
  )
  const row = lookup(us)
  const gpu = row && deviceAtSample(row, devices)
  return (
    <div className="stream-host">
      <Box size={14} />
      <strong>{source.host}</strong>
      {row ? (
        <>
          <span>
            {z ? '订阅主机采样' : 'Stream host sample'} · {Math.round(us / 1000 - row.remoteTs!)} ms
          </span>
          <div>
            {row.gpus.map((g) => (
              <span key={g.index}>
                {g.vendor === 'Ascend' ? 'NPU' : 'GPU'} {g.index} <b>{g.util == null ? '—' : g.util + '%'}</b>
              </span>
            ))}
          </div>
          <button className="vx-btn" onClick={() => source.locate(row, gpu)}>
            {gpu != null
              ? (z ? '定位 GPU ' : 'Locate GPU ') + gpu + ' · UUID'
              : z
                ? '定位到数字孪生'
                : 'Locate in twin'}{' '}
            <ArrowUpRight size={14} />
          </button>
        </>
      ) : (
        <span>
          {z
            ? '订阅主机在该时刻没有可用采样。硬件监控需另行连接。'
            : 'No matching host sample. Connect hardware monitoring separately.'}
        </span>
      )}
    </div>
  )
}
