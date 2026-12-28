import {
  Bell,
  ChevronRight,
  HardDrive,
  Monitor,
  Moon,
  Sun,
  Network,
  Server,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import type { GPU, Host, Lang, RenderSettings } from './types'
import { modelName } from './deviceNames'
import { fmt, gib, online, percent, rate, stamp, summary } from './model'
import { canConnect, connectionLabel, Icon, Meter, Select, statusText, Toggle } from './ui'
import { connectionHelp } from './connectionHelp'
import { ConnectionBar, ConnectionPreferences, type ConnectionControls } from './ConnectionControls'
import { defaults, message, type Alarm, type Rules } from './alerts'
import { native, send } from './desktop'
import { initialAppearance, type Appearance } from './theme'
import { useLayoutEffect, useRef, type ReactNode } from 'react'

export const startSettings = {
  lang: 'zh' as Lang,
  appearance: 'system' as Appearance,
  interval: 1,
  background: false,
  jobHints: true,
  hours: 24,
  mb: 512,
  quality: 'balanced' as RenderSettings['quality'],
  glow: true,
  shadows: true,
  animate: true,
  reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
  rules: defaults,
}
export type Settings = typeof startSettings
export function loadSettings(): Settings {
  let s: Partial<Settings> = {}
  try {
    s = JSON.parse(localStorage.getItem('mf-preferences') || '{}')
  } catch {}
  return { ...startSettings, ...s, appearance: initialAppearance(), rules: { ...defaults, ...s?.rules } }
}
type Edit = { cfg: Settings; change: (s: Partial<Settings>) => void }
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="setting">
      <span>{label}</span>
      {children}
    </label>
  )
}
export function Preferences({
  cfg,
  change,
  close,
  count,
  setCount,
  demo,
  connections,
}: {
  count: number
  setCount: (v: number) => void
  close: () => void
  demo: boolean
  connections: ConnectionControls
} & Edit) {
  const z = cfg.lang === 'zh'
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    element.querySelector<HTMLInputElement>('input[name=appearance]:checked')?.focus()
    return () => element.close()
  }, [])
  const fields = [
    ['glow', '局部辉光', 'Glow'],
    ['shadows', '阴影', 'Shadows'],
    ['animate', '活动动画', 'Animation'],
    ['reduced', '减弱动态效果', 'Reduced motion'],
    ['background', '关窗后在菜单栏继续监控', 'Monitor after closing window'],
  ] as const
  return (
    <dialog
      ref={dialog}
      className="modal-bg"
      aria-label={z ? '设置' : 'Settings'}
      onCancel={close}
      onClick={close}
    >
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header>
          <SlidersHorizontal size={16} />
          {z ? '设置' : 'Settings'}
          <Icon icon={X} label={z ? '关闭' : 'Close'} onClick={close} />
        </header>
        <div className="setting">
          <span id="appearance-label">{z ? '外观' : 'Appearance'}</span>
          <div className="appearance" role="radiogroup" aria-labelledby="appearance-label">
            {(
              [
                ['light', Sun, z ? '白色' : 'Light'],
                ['dark', Moon, z ? '黑色' : 'Dark'],
                ['system', Monitor, z ? '跟随系统' : 'System'],
              ] as const
            ).map(([mode, Symbol, label]) => (
              <label key={mode}>
                <input
                  type="radio"
                  name="appearance"
                  value={mode}
                  checked={cfg.appearance === mode}
                  onChange={() => change({ appearance: mode })}
                />
                <span>
                  <Symbol size={14} aria-hidden="true" />
                  {label}
                </span>
              </label>
            ))}
          </div>
        </div>
        <Field label="语言 / Language">
          <Select
            label="Language"
            value={cfg.lang}
            items={[
              ['zh', '简体中文'],
              ['en', 'English'],
            ]}
            onChange={(lang) => change({ lang: lang as Lang })}
          />
        </Field>
        <Field label={z ? '渲染质量' : 'Quality'}>
          <Select
            label="Quality"
            value={cfg.quality}
            items={[
              ['low', z ? '节能' : 'Low'],
              ['balanced', z ? '均衡' : 'Balanced'],
              ['high', z ? '高' : 'High'],
            ]}
            onChange={(q) => change({ quality: q as Settings['quality'] })}
          />
        </Field>
        {fields.map(([k, a, b]) => (
          <Field key={k} label={z ? a : b}>
            <Toggle label={z ? a : b} value={cfg[k]} onChange={(v) => change({ [k]: v })} />
          </Field>
        ))}
        {native && !demo && <ConnectionPreferences connections={connections} lang={cfg.lang} />}
        {!demo && (
          <Field label={z ? '识别本账号的模型参数与训练日志' : 'Read my model flags and training logs'}>
            <Toggle
              label={z ? '识别训练信息' : 'Read training hints'}
              value={cfg.jobHints}
              onChange={(v) => change({ jobHints: v })}
            />
          </Field>
        )}
        {demo && (
          <Field label={z ? 'atlas-01 演示卡数' : 'atlas-01 demo GPUs'}>
            <Select
              label="Demo GPUs"
              value={count}
              items={[1, 2, 4, 8, 16].map((n) => [n, n + ' GPU'])}
              onChange={(v) => setCount(+v)}
            />
          </Field>
        )}
        <h4>
          <HardDrive />
          {z ? '本地历史' : 'Local history'} · SQLite
        </h4>
        <Field label={z ? '保留时长' : 'Retention'}>
          <Select
            label="Retention"
            value={cfg.hours}
            items={[1, 6, 24, 72, 168, 720].map((n) => [n, n + ' h'])}
            onChange={(v) => change({ hours: +v })}
          />
        </Field>
        <Field label={z ? '容量上限' : 'Size limit'}>
          <Select
            label="Limit"
            value={cfg.mb}
            items={[128, 256, 512, 1024, 2048, 4096].map((n) => [n, n + ' MiB'])}
            onChange={(v) => change({ mb: +v })}
          />
        </Field>
        <p>
          {z
            ? '缩短保留时长或减小容量将清理较早的样本。模拟数据仅在内存中保留。'
            : 'Lower limits remove older data. Demo samples stay in memory.'}
        </p>
      </div>
    </dialog>
  )
}
export function Alerts({
  alarms,
  cfg,
  change,
  clear,
  demo,
}: { alarms: Alarm[]; clear: () => void; demo: boolean } & Edit) {
  const z = cfg.lang === 'zh',
    r = cfg.rules
  const fields: [Exclude<keyof Rules, 'notify'>, string, string, string, number, number][] = [
    ['temp', '温度上限', 'Temperature', '°C', 1, 140],
    ['mem', '显存占用', 'Memory', '%', 1, 100],
    ['idle', '持续空闲', 'Idle duration', 's', 1, 86400],
    ['drop', '显存释放', 'Memory released', 'MiB', 1, 1048576],
    ['hold', '过热 / 显存 / 缺测持续', 'Threshold duration', 's', 0, 3600],
    ['cool', '重复告警冷却', 'Cooldown', 's', 1, 86400],
    ['pid', '跟踪进程（0 关闭）', 'Watch PID (0 off)', 'PID', 0, 2147483647],
  ]
  return (
    <div className="alert-page">
      <section>
        <h3>
          <Bell size={17} />
          {z ? '告警记录' : 'Alert log'}
          <Icon
            icon={Trash2}
            label={z ? '清空记录' : 'Clear log'}
            disabled={!alarms.length}
            onClick={clear}
          />
        </h3>
        {demo ? (
          <div className="empty">{z ? '演示模式不产生真实告警' : 'DEMO does not trigger alerts'}</div>
        ) : alarms.length ? (
          alarms.map((a, i) => (
            <div className="log" key={i}>
              <time>{stamp(a.ts)}</time>
              <b>{a.host}</b>
              {message(a, cfg.lang)}
            </div>
          ))
        ) : (
          <div className="empty">{z ? '暂无告警' : 'No alerts'}</div>
        )}
      </section>
      <section>
        <h3>
          <SlidersHorizontal size={17} />
          {z ? '告警规则' : 'Alert rules'}
        </h3>
        {native && (
          <Field label={z ? 'macOS 通知' : 'macOS notifications'}>
            <Toggle
              value={r.notify}
              label="Notifications"
              onChange={(v) => {
                change({ rules: { ...r, notify: v } })
                if (v) send('authorize')
              }}
            />
          </Field>
        )}
        {fields.map(([key, a, b, u, min, max]) => (
          <Field key={key} label={z ? a : b}>
            <span>
              <input
                type="number"
                defaultValue={r[key]}
                min={min}
                max={max}
                onBlur={(e) => {
                  const v = Math.round(Math.min(max, Math.max(min, +e.target.value)))
                  e.target.value = String(v)
                  change({ rules: { ...r, [key]: v } })
                }}
              />
              {u}
            </span>
          </Field>
        ))}
        <p>
          {z
            ? '空闲需满足利用率、显存均低于 5%，且未发现进程。仅在连续有效采样下判断 PID 离开。SSH 断连会单独提醒。'
            : 'Idle requires utilization and memory below 5% with a known empty process list. SSH loss is tracked separately.'}
        </p>
      </section>
    </div>
  )
}
function deviceCount(devices: GPU[]) {
  const npus = devices.filter((g) => g.vendor === 'Ascend').length
  const gpus = devices.length - npus
  return [gpus || !npus ? gpus + ' GPU' : '', npus ? npus + ' NPU' : ''].filter(Boolean).join(' · ')
}

export function Overview({
  hosts,
  lang,
  pick,
  connect,
  demo,
  connections,
}: {
  hosts: Host[]
  lang: Lang
  pick: (n: string) => void
  connect: (n: string, on: boolean) => void
  demo: boolean
  connections: ConnectionControls
}) {
  const z = lang === 'zh',
    live = hosts.filter(online),
    gpus = live.flatMap((h) => h.sample!.gpus),
    queued = new Set(connections.queued)
  return (
    <div className="overview">
      <h3>
        <Network size={18} />
        {z ? '集群总览' : 'Cluster overview'}
        <small>
          {live.length} / {hosts.length} {z ? '在线' : 'online'} · {deviceCount(gpus)}
        </small>
      </h3>
      {!demo && native && hosts.length > 0 && <ConnectionBar {...{ connections, lang }} />}
      {!demo && (!native || !hosts.length) && (
        <p className="connect-guide">
          {!native
            ? z
              ? '请打开桌面版使用 SSH。'
              : 'Use the desktop app for SSH.'
            : z
              ? '未发现可用主机。请先在 ~/.ssh/config 中添加 Host 别名。'
              : 'Add a Host alias in ~/.ssh/config.'}
        </p>
      )}
      {hosts.map((h) => {
        const waiting = !demo && queued.has(h.name),
          s = h.sample,
          data = summary(s),
          cpu = modelName(s?.system?.cpuModel),
          missing = z ? '型号未采集' : 'Model unavailable'
        return (
          <section key={h.name}>
            <header>
              <button className="mf-connection-host" title={h.name} onClick={() => pick(h.name)}>
                <Server size={16} />
                <b>{h.name}</b>
                <ChevronRight size={14} />
              </button>
              <span>
                <i className={'dot ' + h.status} />
                {waiting ? (z ? '排队中' : 'Queued') : statusText(h.status, lang)}
              </span>
              {s && <time>{stamp(s.ts)}</time>}
              {!demo && (
                <button className="pill" onClick={() => connect(h.name, !waiting && canConnect(h))}>
                  {waiting ? (z ? '取消排队' : 'Cancel queued') : connectionLabel(h, lang)}
                </button>
              )}
            </header>
            {connectionHelp(h, lang) && <p>{connectionHelp(h, lang)}</p>}
            {s && (
              <>
                <div className="summary">
                  <span>
                    {deviceCount(s.gpus)} · {data.idle ?? '—'} {z ? '空闲' : 'idle'}
                  </span>
                  <span>CPU {fmt(s.system?.cpu, '%')}</span>
                  <span>RAM {gib(s.system?.memUsed)} GiB</span>
                  <span>
                    ↓ {rate(s.system?.netRx)} ↑ {rate(s.system?.netTx)}
                  </span>
                </div>
                <div className="mf-overview-cpu">
                  <b>CPU</b>
                  <span className="mf-cpu-model" data-missing={!cpu}>
                    {cpu || missing}
                  </span>
                  {s.system?.cores != null && (
                    <span>
                      {s.system.cores} {z ? '个逻辑处理器' : 'logical CPUs'}
                    </span>
                  )}
                </div>
                {s.gpus.map((g) => {
                  const name = modelName(g.name)
                  return (
                    <div key={g.index} className="overview-gpu">
                      <b>
                        {g.vendor === 'Ascend' ? 'NPU' : 'GPU'} {g.index}
                      </b>
                      <span className="mf-device-model" data-missing={!name} title={name}>
                        {name || missing}
                      </span>
                      <Meter value={g.util} />
                      <b>{fmt(g.util, '%')}</b>
                      <Meter value={percent(g.memUsed, g.memTotal)} color="var(--blue)" />
                      <b>{gib(g.memUsed)} GiB</b>
                      <b>{fmt(g.temp, ' °C')}</b>
                    </div>
                  )
                })}
              </>
            )}
          </section>
        )
      })}
      {!hosts.length && <div className="empty">{z ? '未发现 SSH Host 别名' : 'No SSH aliases found'}</div>}
    </div>
  )
}
