# 训练事件与硬件联合记录

**“导出联合记录”会保留完整的设备 UUID。** 需要把训练事件和同期硬件采样一起带到离线环境时，再选择这个选项。常规“导出事件”不附加硬件采样。两个选项中的训练事件都可能含有 Rank、设备标识、进程号、步骤、模块名和损失等信息，分享前请检查内容。

硬件部分保留远端时间、采样周期、设备型号、UUID、PCI 信息、指标和拓扑，包括可核对的上游桥链、NUMA 节点及其来源。导出时按字段重新构造，排除 SSH 别名、用户、进程列表、系统统计、完整系统路径、采集器名称、接收时间、诊断和备注。设备 UUID、PCI 地址、硬件组合和具体时间仍可能用于识别设备或作业。

## 时间对应与缺测

- 使用同一订阅主机的远端时钟。事件的 `ts` 和 `dur` 按微秒计，设备采样的 `remoteTs` 是 Unix 整数毫秒。时间范围从 UTC 2000-01-01 开始，到 UTC 2100-01-01 之前。Mac 收包时间不参与匹配。
- 导出包含起点和终点之间的采样，以及起点之前最近的一帧，前提是该帧与起点相距不超过它自身的采样周期。过滤其他主机、演示数据、缺少有效远端时间或周期的行。该主机剩余时间戳出现重复或倒退时，取消硬件导出，不通过排序修复时钟。
- 采样周期 `interval` 支持 1、2、5、10 秒。文件内保留空设备帧表示采集中断，避免沿用上一次负载。整份记录至少包含一次设备观测。数值 `0` 是实测零值，`null` 表示未测得，缺失的方向和设备不会用其他数据补齐。
- 时间匹配只能提供同期背景。每张卡的利用率可能包含其他进程的工作。事件中的 Rank、设备序号或 PCI 地址不能替代完整物理 GPU UUID。读入时可以检查字段和时间顺序，无法证明文件来源或采样真实性。

## 版本 1 的文件结构

顶层沿用 Chrome Trace JSON，新增可选的 `mikufluxHardware`。以下为合成的最小单卡示例。

```json
{
  "traceEvents": [
    {"ph":"X","name":"Forward","ts":1750000000100000,"dur":3200,"pid":1,"tid":1}
  ],
  "mikufluxHardware": {
    "version": 1,
    "samples": [
      {
        "remoteTs": 1750000000000,
        "interval": 1,
        "gpus": [
          {
            "index": 0, "vendor": "NVIDIA", "name": "GPU",
            "uuid": "GPU-01234567-89ab-cdef-0123-456789abcdef",
            "bus": "00000000:0a:00.0", "numa": 0, "numaSource": "sysfs",
            "pciPath": ["0000:00:1b.0", "0000:02:00.0"],
            "util": 70, "memUtil": null, "memUsed": 100, "memTotal": 1024,
            "temp": 52, "power": 80, "powerLimit": 200,
            "clock": 1300, "memClock": null, "ecc": 0,
            "rx": 0, "tx": 3.5, "nvRx": null, "nvTx": null
          }
        ],
        "links": []
      }
    ]
  }
}
```

硬件对象和每帧仅允许示例中的键。时间戳严格递增，每帧设备编号、非空 UUID 和规范化的 PCI 地址不得重复。UUID 的重复检查忽略十六进制大小写。指标字段必须存在，未提供数值时填 `null`。以下上限是文件校验边界。

| 字段 | 允许值 |
|---|---|
| `index`、`vendor`、`name` | 0–1023 的整数，厂商为 NVIDIA 或 Ascend。型号最长 96 个 Unicode 码点，允许字母、数字和常用型号符号 |
| `uuid` | 完整的 NVIDIA `GPU-` 加 8-4-4-4-12 位十六进制 UUID，或 `null`。导出遇到缩略值时保留空值 |
| 可选 `bus`、`pcie`、`mig` | PCI 地址，例如 `0000:0a:00.0`，PCIe 规格例如 `Gen 4 ×16`，MIG 状态为 `Enabled` 或 `Disabled`。可以为空 |
| 可选 `numa`、`numaSource` | 两者同时出现。节点为 0–65535 的整数，来源为 `sysfs` 或 `topo` |
| 可选 `pciPath` | 最多 16 个小写 PCI 地址，由根到叶排序，不含本卡。空数组表示根总线直连。缺测时省略字段 |
| `util`、`memUtil` | 0–100%，Ascend 的 `util` 为 AICore 活动百分比 |
| `memUsed`、`memTotal` | 非负 MiB，最大 2²⁵。已知容量须为正，已用量不能超过已知容量 |
| `temp`、`power`、`powerLimit` | 0–250 °C，功率最大 100,000 W，功率上限须为正 |
| `clock`、`memClock`、`ecc` | 时钟 0–1,000,000 MHz，ECC 为非负安全整数 |
| `rx`、`tx`、`nvRx`、`nvTx` | PCIe 和 NVLink 汇总收发速率，0–10⁹ MB/s |

NUMA 与上游桥字段仅允许关联到可核对 PCI 地址的 NVIDIA GPU。同一链上的设备必须在同一 PCI 域，每条总线只能出现一次。上游桥不能同时是 GPU 端点，同一条下游总线不能指向不同父设备。离线读取旧文件时保留缺测，不补入当前主机的拓扑。新版导出的可选字段可能被严格限制已知字段的旧版应用拒绝。采集依据见[硬件拓扑](collection.md#gpu-所属-numa-节点与-pci-路径)。

每条链路包含 `from`、`to` 和 `kind`。两端必须是这一帧中不同的设备，反向重复的设备对也会被拒绝。拓扑类型限 `PIX`、`PXB`、`PHB`、`NODE`、`SYS`、`SOC` 或 `NV1` 至 `NV64`。仅 NVIDIA 设备之间的 NVLink 可携带可选 `forward` 和 `reverse` 数值，单位与范围同上。其他类型只保留可达关系。卡级汇总速率无法推出具体对端。

每份文件最多 4,096 帧，每帧最多 64 张卡、2,016 对链路。所有帧累计最多 32,768 条设备记录和 65,536 条链路。超限时不静默裁剪。

## 接口与验证

[traceHardware.ts](../src/views/traceHardware.ts) 的 `exportHardware(samples, host, startUs, endUs)` 在没有可用数据、时间不可靠或超限时返回 `undefined`。传给 `readHardware` 的是 `mikufluxHardware` 本身的值。只有 `undefined` 表示未附加，其他无效值、未知版本、未知字段和超限数据均抛出 `Error('hardware')`。

读回后每条 `Sample` 的 `host` 固定为 `recording`，`source` 为 `MikuFlux`，`ts` 与 `remoteTs` 相同，`user`、`processes`、`system` 均为 `null`。两个函数仅在内存中处理参数。定向测试可在项目根目录运行。

```sh
node --experimental-strip-types --test tests/traceHardware.test.ts
```
