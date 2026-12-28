export type Lang = 'zh' | 'en'
export type Num = number | null
export type Metric = 'util' | 'memUsed' | 'power' | 'temp' | 'rx' | 'tx' | 'nvRx' | 'nvTx' | 'memUtil'
// Observations belong to one Linux process incarnation on one device.
export interface Observation {
  started: number
  scope: 'owner' | 'other' | 'unknown'
  sm?: number
  mem?: number
  smAt?: number
  smSource?: 'nvml' // Older captures and CLI fallback use pmon
  cpu?: number
  family?: string
  launcher?: string
  config?: boolean // includes fields from the owner's existing output
  rank?: number
  world?: number
  runId?: string // opaque identifier, never the raw job name
  route?: { expert: number; peer: number; tokens: number }
  phase?: 'forward' | 'backward' | 'optimizer'
  activeLayer?: number // explicit zero-based index at the last logged phase
  layers?: number
  hidden?: number
  heads?: number
  experts?: number
  seq?: number
  tp?: number
  pp?: number
  dp?: number
  ep?: number
  cp?: number
  batch?: number
  step?: number
  stepScope?: 'matched' | 'mismatch' // explicit log rank compared with this worker
  series?: { step: number; loss?: number; lr?: number }[] // log order, no hardware timestamps
  events?: {
    step: number
    phase?: 'forward' | 'backward' | 'optimizer'
    activeLayer?: number
    route?: { expert: number; peer: number; tokens: number }
  }[] // observed log order only, without kernel timestamps
  total?: number
  loss?: number
  lr?: number
  logAt?: number
  output?: 'file' | 'pipe' | 'tty' | 'unavailable'
}
export interface Proc {
  observation?: Observation
  framework?: 'pytorch' | 'pytorch-autograd' | null
  pid: number
  gpu: number
  user: string | null
  name: string
  memory: Num // MiB
  elapsed: Num // seconds
  command: string | null
}
export interface GPU {
  index: number
  name: string
  uuid: string | null
  vendor: 'NVIDIA' | 'Ascend'
  util: Num // percent of busy time or AICore %
  memUsed: Num // MiB
  memTotal: Num
  memUtil: Num // memory activity %
  temp: Num
  power: Num
  powerLimit: Num
  clock: Num // MHz
  memClock: Num
  rx: Num // PCIe MB/s
  tx: Num
  nvRx: Num // aggregate NVLink MB/s
  nvTx: Num
  ecc: Num
  bus?: string | null
  numa?: number
  numaSource?: 'sysfs' | 'topo'
  pciPath?: string[] // upstream bridge BDFs, root first. Empty means root bus, absent means unknown.
  pcie?: string | null
  mig?: string | null
}
export interface Link {
  from: number
  to: number
  kind: string // topology only unless measured rates are supplied
  forward?: Num // MB/s
  reverse?: Num
}
export interface SystemStats {
  cpuModel?: string // Linux processor name when reported in this sample
  cpu: Num
  cores: Num
  memUsed: Num // MiB
  memTotal: Num
  swapUsed: Num
  swapTotal: Num
  diskUsed: Num // GiB
  diskTotal: Num
  read: Num // MB/s
  write: Num
  netRx: Num
  netTx: Num
  load: Num
  uptime: Num // s
  ts?: number
}
export interface Sample {
  host: string
  ts: number // unix ms
  remoteTs?: number // Original host clock in milliseconds, never synthesized
  interval: number // seconds
  source: string
  user: string | null
  gpus: GPU[]
  processes: Proc[] | null
  links: Link[]
  system: SystemStats | null
  note?: string
  phase?: string
  demo?: boolean
}
export interface Host {
  name: string
  status: 'offline' | 'connecting' | 'online' | 'error' | 'stale'
  sample?: Sample
  error?: string
  reason?: string
  retrying?: boolean
}
export type Quality = 'low' | 'balanced' | 'high'
export interface RenderSettings {
  quality: Quality
  glow: boolean
  shadows: boolean
  animate: boolean
  reduced: boolean
}
export type CameraAction = 'isometric' | 'top' | 'front' | 'focus' | 'reset' | 'in' | 'out'
export interface PhaseMark {
  index: number
  phase: 'Forward' | 'Backward' | 'Optimizer Step'
  progress: number
}
export interface TwinProps {
  logical?: boolean
  logicalCluster?: boolean
  relations?: boolean
  onJob?: (job: import('./views/jobs').Job) => void
  fabric?: boolean
  phaseMark?: PhaseMark
  theme: 'light' | 'dark'
  lang: Lang
  sample?: Sample
  hosts: Host[]
  cluster: boolean
  selected: number | null
  focused: boolean
  onSelect: (gpu: number | null, focus?: boolean) => void
  onHost: (name: string) => void
  onLink: (link: Link) => void
  settings: RenderSettings
  orbit: boolean
  ortho: boolean
  camera: { action: CameraAction; id: number }
  onFps: (fps: number) => void
}
export interface ViewProps {
  lang: Lang
  sample?: Sample
  history: Sample[]
  selected: number | null
  onFocus: (gpu: number) => void
}
