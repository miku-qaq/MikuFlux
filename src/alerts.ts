import type { GPU, Sample, Lang } from './types.ts'
import { idle, percent } from './model.ts'
export const defaults = {
  temp: 85,
  mem: 95,
  idle: 300,
  drop: 8192,
  pid: 0,
  hold: 10,
  cool: 300,
  notify: false,
}
export type Rules = typeof defaults
export interface Alarm {
  ts: number
  host: string
  gpu?: number
  zh: string
  en: string
}
export const message = (a: Alarm, l: Lang) => (a.gpu == null ? '' : 'GPU ' + a.gpu + ' · ') + a[l]
// Do not compare measurements across a replacement in the same slot.
const deviceKey = (g: GPU) => JSON.stringify([g.index, g.vendor, g.uuid || [g.name, g.bus || '']]) + ':'

export class Watcher {
  prev?: Sample
  since = new Map<string, number>()
  last = new Map<string, number>()
  lost(host: string, ts: number, settings: Rules): Alarm[] {
    const was = this.prev
    this.prev = undefined
    this.since.clear()
    if (!was || ts - (this.last.get('ssh') ?? -Infinity) < settings.cool * 1000) return []
    this.last.set('ssh', ts)
    return [{ ts, host, zh: 'SSH 连接中断', en: 'SSH disconnected' }]
  }
  sample(s: Sample, r: Rules): Alarm[] {
    if (s.demo) return []
    const alarms: Alarm[] = []
    const { ts, host } = s
    let prev = this.prev
    if (
      prev &&
      (prev.host !== host || ts <= prev.ts || ts - prev.ts > Math.max(prev.interval, s.interval) * 1500)
    ) {
      prev = undefined
      this.since.clear()
    }
    function emit(
      this: Watcher,
      key: string,
      active: boolean,
      delay: number,
      zh: string,
      en: string,
      gpu?: number,
    ) {
      if (!active) {
        this.since.delete(key)
        return
      }
      if (!this.since.has(key)) this.since.set(key, ts)
      if (ts - this.since.get(key)! < delay * 1000 || ts - (this.last.get(key) ?? -Infinity) < r.cool * 1000)
        return
      this.last.set(key, ts)
      alarms.push({ ts, host, zh, en, gpu })
    }
    const check = emit.bind(this)
    const before = new Map(prev?.gpus.map((g) => [deviceKey(g), g]))
    const now = new Set(s.gpus.map(deviceKey))
    check('host:no-device', !s.gpus.length, r.hold, '未采集到任何设备', 'No devices reported')
    for (const g of s.gpus) {
      const id = g.index
      const key = deviceKey(g)
      check(key + 'idle', idle(s, g), r.idle, '持续空闲', 'Sustained idle', id)
      check(key + 'temp', g.temp != null && g.temp >= r.temp, r.hold, '温度过高', 'High temperature', id)
      check(
        key + 'mem',
        (percent(g.memUsed, g.memTotal) ?? -1) >= r.mem,
        r.hold,
        '显存临界',
        'Memory pressure',
        id,
      )
      const old = before.get(key)
      check(
        key + 'drop',
        g.memUsed != null && old?.memUsed != null && old.memUsed - g.memUsed >= r.drop,
        0,
        '显存释放',
        'Memory released',
        id,
      )
      check(
        key + 'unavailable',
        g.util == null && g.memUsed == null,
        r.hold,
        '设备指标不可用',
        'Device unavailable',
        id,
      )
    }
    let continuous = before.size === now.size && now.size > 0
    for (const [key, g] of before) {
      if (now.has(key)) continue
      continuous = false
      for (const timer of this.since.keys()) if (timer.startsWith(key)) this.since.delete(timer)
      check('missing' + g.index, true, 0, '原设备从采样中消失', 'Device missing in sample', g.index)
    }
    if (
      continuous &&
      r.pid &&
      prev?.processes?.some((p) => p.pid === r.pid) &&
      s.processes &&
      !s.processes.some((p) => p.pid === r.pid)
    ) {
      check(
        'exit' + r.pid,
        true,
        0,
        '进程 ' + r.pid + ' 已离开设备列表',
        'PID ' + r.pid + ' left the device list',
      )
    }
    this.prev = s
    return alarms
  }
}
