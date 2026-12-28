import { gpuLabel } from './deviceNames.ts'
import { avg, online, summary } from './model.ts'
import type { Page } from './Sidebar'
import type { Host, Lang, Sample } from './types.ts'
import { jobsAt, priority } from './views/jobs.ts'
import { shortMetric } from './views/stepHistoryData.ts'
import { verifiedProgress } from './views/stepReplay.ts'

interface MenuState {
  demo: boolean
  lang: Lang
  selected: string
  page: Page
  alerts: number
}

// Present the same automatic selection that a click opens in the twin. Only
// native-approved labels and verified scalar values go back across the bridge.
function task(sample: Sample, lang: Lang) {
  const job = jobsAt(sample).find((j) => priority(j) > 0)
  if (!job) return
  const { observation: o, process } = job
  const fields: string[] = []
  const framework = process.framework ? 'PyTorch' : undefined
  const label = (o.scope === 'owner' && (o.family || o.launcher)) || framework
  if (label && /^[a-zA-Z0-9 ]{1,24}$/.test(label)) fields.push(label)
  if (verifiedProgress(o, sample.remoteTs)) {
    fields.push(lang === 'zh' ? '第 ' + o.step + ' 步' : 'Step ' + o.step)
    if (o.loss != null && Number.isFinite(o.loss) && o.loss >= 0 && o.loss <= 1e12)
      fields.push('Loss ' + shortMetric(o.loss, 5))
  } else if (o.scope === 'owner' && o.layers && Number.isSafeInteger(o.layers) && o.layers > 0) {
    fields.push(o.layers + (lang === 'zh' ? ' 层' : ' layers'))
  }
  return fields.join(' · ') || undefined
}

function models(sample: Sample) {
  const names = new Set(sample.gpus.map((g) => gpuLabel(g.name)).filter((n) => n && !/[/\\]/.test(n)))
  const text = [...names].slice(0, 2).join(' / ') + (names.size > 2 ? ' +' + (names.size - 2) : '')
  return text.length > 44 ? text.slice(0, 43) + '…' : text
}

// Keep the full fleet totals even when the menu only has room for its first
// 64 rows. Offline aliases are private unless they are the current selection.
export function statusMenu(hosts: Host[], { demo, lang, selected, page, alerts }: MenuState) {
  const current = hosts.find((h) => h.name === selected)
  const active = hosts.filter(online)
  const devices = active.flatMap((h) => h.sample!.gpus)
  const live = new Map(active.map((h) => [h, summary(h.sample)]))
  const list = hosts.filter((h) => h !== current && h.status !== 'offline')
  if (current) list.unshift(current)
  const totals = [...live.values()]
  return {
    demo,
    page,
    selected,
    alerts: demo ? 0 : alerts,
    online: active.length,
    devices: devices.length,
    util: avg(devices.map((g) => g.util)),
    idle:
      totals.length && totals.every((s) => s.idle != null) ? totals.reduce((n, s) => n + s.idle!, 0) : null,
    hosts: list.slice(0, 64).map((h) => {
      const metrics = live.get(h)
      const sample = metrics && h.sample
      const job = sample && !demo && task(sample, lang)
      return {
        name: h.name,
        status: h.status === 'online' && !sample ? 'connecting' : h.status,
        devices: metrics?.count ?? 0,
        idle: metrics?.idle ?? null,
        util: metrics?.util ?? null,
        model: sample ? models(sample) : '',
        ...(job ? { job } : {}),
      }
    }),
  }
}
