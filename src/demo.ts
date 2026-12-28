import type { GPU, Link, Proc, Sample } from './types.ts'

export const scenarios = {
  moe: ['MoE 训练', 'MoE Training'],
  idle: ['空闲', 'Idle'],
  compute: ['高强度计算', 'Heavy Compute'],
  dp: ['数据并行训练', 'Data Parallel Training'],
  tp: ['张量并行训练', 'Tensor Parallel Training'],
  pp: ['流水线并行训练', 'Pipeline Parallel Training'],
  memory: ['显存压力', 'Memory Pressure'],
  comm: ['通信瓶颈', 'Communication Bottleneck'],
  imbalance: ['负载不均', 'GPU Imbalance'],
}
export type Scenario = keyof typeof scenarios
export const servers = ['atlas-01', 'orion-08', 'nova-02']
const profiles = [
  { name: 'NVIDIA H100 SXM', mem: 81920, watts: 700 },
  { name: 'NVIDIA RTX A6000', mem: 49140, watts: 300 },
  { name: 'Ascend 910B', mem: 65536, watts: 350 },
]
const clamp = (x: number, max = 100) => Math.max(0, Math.min(max, x))
const r = Math.round
const wave = (x: number) => Math.sin(x) * 0.5 + 0.5
const phases = [
  'Dispatch',
  'All-to-All',
  'Experts',
  'Experts',
  'Experts',
  'Experts',
  'Combine',
  'Backward',
  'Backward',
  'All-to-All',
  'Optimizer',
  'Forward',
]
export function demoSample(
  host: string,
  count: number,
  scenario: Scenario,
  ts: number,
  interval = 1,
): Sample {
  const h = Math.max(0, servers.indexOf(host))
  const { name, mem, watts } = profiles[h]
  const t = ts / 1000 + h * 4
  const step = Math.floor((t % 24) / 2)
  const phase = {
    moe: phases[step],
    idle: 'Idle',
    compute: 'GEMM',
    dp: step >= 9 ? 'All-Reduce' : 'Backward',
    tp: step % 2 ? 'All-Gather' : 'GEMM',
    pp: 'Microbatch ' + (step + 1),
    memory: 'Attention',
    comm: 'All-to-All',
    imbalance: 'Experts',
  }[scenario]
  const gpus: GPU[] = []
  const processes: Proc[] = []
  const links: Link[] = []
  const idle = scenario === 'idle'
  for (let i = 0; i < count; i++) {
    const x = t + i * 7
    const v = wave(x * 0.48) * 7 + wave(x * 1.7) * 4 + wave(x * 0.14) * 10
    const exchange = [1, 6, 9].includes(step)
    const bubble = (step + 12 - (i % 6)) % 6 < 2
    const u = {
      idle: 0,
      compute: 93 + v * 0.33,
      dp: step >= 9 ? 24 + v : 78 + v,
      tp: step % 2 ? 36 + v : 77 + v,
      moe: [81, 63, 42, 76][i % 4] + v - (exchange ? 18 : 0) - h * 6,
      pp: bubble ? 1 + v * 0.2 : 75 + v,
      memory: 54 + v,
      comm: i % 2 === 0 ? 13 + v : 49 + v,
      imbalance: [96, 52, 21, 0][i % 4] + (i % 4 === 3 ? 0 : v * 0.6),
    }[scenario]
    const util = r(clamp(u))
    const active = !idle && u > 0
    const ratio = active
      ? scenario === 'memory'
        ? 0.965 + 0.027 * wave(x * 0.3)
        : [0.735, 0.594, 0.452, 0.661][i % 4] + wave(x * 0.19) * 0.048 + v * 0.001
      : 0.001
    const used = r(mem * ratio)
    const transfer = {
      idle: 0,
      compute: 0.012,
      dp: step >= 9 ? 0.95 : 0.02,
      tp: step % 2 ? 0.92 : 0.15,
      moe: exchange ? 0.94 : 0.22 + wave(x * 0.9) * 0.25,
      pp: bubble ? 0.03 : 0.25,
      memory: 0.11,
      comm: i % 2 === 0 ? 1 : 0.45,
      imbalance: active ? 0.08 : 0,
    }[scenario]
    const rate = (n: number) => r(n * transfer * (0.66 + wave(x * 0.77 + n) * 0.34))
    const uuid = 'GPU-3b28' + (5016 + h).toString(16) + '-39dc-49cf-8fbe-2a37b160' + String(2931 + i)
    gpus.push({
      index: i,
      name,
      uuid: h === 2 ? null : uuid,
      vendor: h === 2 ? 'Ascend' : 'NVIDIA',
      util,
      memUsed: used,
      memTotal: mem,
      memUtil: active ? r(clamp(util * 0.64 + wave(x * 0.47) * 20)) : 0,
      temp: r(35 + util * 0.36 + 3 * wave(x * 0.26)),
      power: r(watts * (0.084 + 0.0086 * util)),
      powerLimit: watts,
      clock: r(active ? 1300 + util * 5 : 210),
      memClock: active ? 2619 : 405,
      rx: rate(18840),
      tx: rate(14703),
      nvRx: h === 0 ? 0 : null,
      nvTx: h === 0 ? 0 : null,
      ecc: h === 2 ? null : 0,
      bus: '0000:' + ((i + 2) * 8).toString(16) + ':00.0',
      pcie: h === 0 ? 'Gen 5 ×16' : 'Gen 4 ×16',
    })
    if (active) {
      const sec = 5400 + Math.floor(t % 3600)
      processes.push({
        gpu: i,
        pid: 18103 + i,
        user: 'research',
        name: 'python',
        memory: used - 684,
        elapsed: sec,
        command: 'python pretrain.py --local-rank ' + i,
      })
      processes.push({
        gpu: i,
        pid: 19046 + i,
        user: 'research',
        name: 'torch_worker',
        memory: 512,
        elapsed: sec - 7,
        command: 'torch_worker',
      })
    }
    if (h === 0 && count > 1) {
      // Synthetic grid pairs only. Count both endpoints of the same directed transfer.
      const cols = count <= 4 ? 2 : count <= 6 ? 3 : count <= 16 ? 4 : Math.ceil(Math.sqrt(count * 1.45))
      for (const j of [i + 1, i + cols]) {
        if (j >= count || (j === i + 1 && j % cols === 0)) continue
        const forward = rate(83509 - (j % 3) * 5000),
          reverse = rate(67588 - i * 550)
        links.push({ from: i, to: j, kind: 'NV4', forward, reverse })
      }
    }
  }
  for (const { from, to, forward = 0, reverse = 0 } of links) {
    gpus[from].nvTx! += forward!
    gpus[from].nvRx! += reverse!
    gpus[to].nvTx! += reverse!
    gpus[to].nvRx! += forward!
  }
  const load = idle ? 0 : wave(t * 0.16)
  return {
    host,
    ts,
    interval,
    gpus,
    processes,
    links,
    user: 'research',
    source: 'MockProvider',
    demo: true,
    phase,
    system: {
      cpuModel: [
        'AMD EPYC 7763 64-Core Processor',
        'Intel(R) Xeon(R) Gold 6338 CPU @ 2.00GHz',
        'Kunpeng 920',
      ][h],
      cpu: r(7 + 42 * load),
      cores: 128,
      memTotal: 524288,
      memUsed: r(61200 + 165300 * load),
      swapUsed: 0,
      swapTotal: 8192,
      diskUsed: 1341,
      diskTotal: 4096,
      read: r(327 * load),
      write: r(82 * load),
      netRx: r(9621 * load),
      netTx: r(6871 * load),
      load: r(52 * load),
      uptime: 832840 + Math.floor(t % 86400),
      ts,
    },
  }
}
