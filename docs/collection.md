# SSH 采集与指标语义

## 第一次连接

1. 使用 macOS 桌面应用。浏览器开发版没有调用本机 OpenSSH 的权限。
2. 在连接列表里选择一个已有的具体 SSH 别名。应用读取 `~/.ssh/config` 的 `Host` 和 `Include`，不扫描网络，也不尝试所有主机。
3. 若提示主机密钥未知或发生变化，请先通过管理员等可信渠道核对指纹。确认安全后在终端手动连接一次，再返回应用尝试。身份验证需要已配置的密钥、钥匙串或 SSH Agent，应用没有密码输入和保存功能。
4. 远端需要在非交互 SSH 环境的 PATH 中提供 Python 3.6+，以及可读的 `nvidia-smi`、已有的系统 Python NVML 绑定或 `npu-smi`。普通用户无需 sudo。没有可用设备工具时仍会尝试提供系统指标，GPU 列表为空，进程列表未知。SSH 在线不保证设备健康。

如需排查 PATH，可在 Mac 终端将下面的 `your-alias` 替换成自己选定并已信任的主机。仅执行只读查询。

```sh
ssh -T -oBatchMode=yes -oStrictHostKeyChecking=yes your-alias \
  'command -v python3 && python3 --version; command -v nvidia-smi; command -v npu-smi'
```

### 别名和连接边界

- [Collector.swift](../native/Collector.swift) 只枚举具体别名，支持多个名字、引号、空格、等号、普通文件及符号链接、递归 Include 和 glob。用户配置里的相对路径从 `~/.ssh/` 开始。列表过滤通配模式、排除模式和以连字符开头的值，允许字母、数字、下划线、点、冒号、连字符，最多 255 字节。限制每个配置文件 2 MiB、最多 512 个文件和 16 层递归。路径展开支持 `~`、`%d` 和 HOME 变量。条件 Include 的候选项可能出现在列表中，复杂变量和动态生成的别名可能缺失。
- 实际连接由 `/usr/bin/ssh` 按[系统配置语义](https://man.openbsd.org/ssh_config)解析 HostName、User、Port、IdentityFile、Match、ProxyJump 等。请使用自己信任的 SSH 配置，系统可能执行其中已有的 ProxyCommand 或 Match exec。macOS 系统客户端带有 `UseKeychain=yes`，允许由 OpenSSH 使用已存储的密钥口令。MikuFlux 不接触口令本身。应用固定关闭代理转发、端口转发、X11 转发、LocalCommand 和连接复用，要求严格校验目标主机密钥。别名为独立参数，远端命令只含固定解释器启动代码、脚本字节数、受限采样间隔。
- 每台主机有独立进程和状态。每次连接经标准输入发送一次内置的 [probe.py](../native/probe.py)，Python 用 `-I -B -u` 在内存执行。脚本不写文件，不安装依赖，不启动守护服务，不修改驱动、计数器或训练作业。用户级 Python site-packages 在隔离模式中不可见。采样间隔可选 1、2、5、10 秒，切换间隔会重启该连接。正常断开时关闭输入流并终止本次 SSH 子进程，远端脚本通过 EOF 或管道关闭退出。
- 连接超时 10 秒，首帧最多等待 30 秒，后续等待上限为 8 秒与两倍间隔加 4 秒的较大值。传输异常会按 1、2、4、8、16、32、60 秒退避重试，连续 3 个有效样本后重置。主机密钥和认证失败、缺少 Python 等明确错误停止重试。重试前复核别名是否仍在列表里。原始标准错误不展示、不写入历史。
- 进程信息只读。仅取允许访问的可执行文件路径、进程短名、用户、PID、运行时间和显存。脚本不读取训练进程的 argv 或环境变量。[Store.swift](../native/Store.swift) 还会在保存历史前清空进程 command。历史和手动导出仍可能含用户名、机器别名、UUID、进程名等信息，请按所在团队的数据规范处理。

### PyTorch 线程标记

仅对设备工具报告的可见计算进程进行检查。每隔至少 5 秒轮换检查最多 16 个 PID，每个最多查看 256 个线程的 `/proc/<pid>/task/<tid>/comm`。扫描前后校验进程启动时刻。多批轮询时保留仍可见且启动时刻相同的进程标记，直到本批次重新检查。只有精确匹配 `pt_main_thread` 或 `pt_autograd_` 加 1 到 3 个数字才标记 PyTorch，后者单独显示 Autograd。历史只保存归类字段，未匹配、无权限、超出扫描预算均为未知。

主板摘要出现 PyTorch 时，进程数按匹配的 PID 去重。平均利用率仍是全机有读数设备的算术平均。每张卡上的标签显示该卡全部可见计算进程的去重数。同一 PID 可能占用多张卡。线程名可能由应用自定义，自动求导线程也可空闲常驻，因此标记不能确认模型名称、某次反向传播或当前训练阶段。

## 测量口径

数据契约见 [types.ts](../src/types.ts)。主机、设备编号和 UUID 共同标识采集对象。设备序号可能随重启改变，跨运行比较请核对 UUID。缺失、不支持、无权限、未知值用 JSON `null` 表示。进程 `[]` 表示查到零条可见计算进程，`null` 表示不可确定。

| 指标 | 来源和单位 | 使用边界 |
|---|---|---|
| GPU 活动、显存活动 | NVML 或 `nvidia-smi --query-gpu`，% | 两者分别反映采样窗内执行内核、访问显存的时间占比。不能由此推出 SM Occupancy、具体执行位置或实际带宽 |
| 显存占用 | NVIDIA 显存用量、容量，MiB | 比值来自同一设备的用量和容量。MIG 仅保留物理卡及可读取的模式标识，部分指标不可用 |
| 传感器、时钟、ECC | 温度 °C，功耗与功率上限 W，SM 与显存 MHz，当前驱动周期内不可纠正 ECC 错误总数 | 驱动不支持某些查询字段时会降级，缺少的字段保持未知 |
| PCIe RX / TX | 优先 [NVML PCIe 计数接口](https://docs.nvidia.com/deploy/nvml-api/620/api/group__nvmlDeviceQueries.html)，KB/s 除以 1000，缺失时尝试 `nvidia-smi dmon -s t -c 1` | GPU 视角的接收与发送。按 dmon 列名识别方向，换算为 MB/s。未标单位时按默认 MB/s 解析，显式标注的陌生单位保留缺测。NVML 的观测窗约 20 ms，可能错过短峰值，不能确定对端 |
| 拓扑 | `nvidia-smi topo -m`，约每分钟或设备变化时刷新 | 只保留 GPU 之间的逻辑路径类型。NV# 等符号表达可达性，不能证明当前有数据流或物理插槽位置 |
| NVLink | `nvidia-smi nvlink -gt d` 的有效载荷累计 KiB。按相邻两次的单调时钟差分，再乘以 1024 并除以 10⁶，得到 MB/s | 只汇总读到的通道。首帧、间隔超过 25 秒、计数器回退或通道集合变化时不画对应速率。直连速率要求相邻两帧都能通过 NVML 交叉验证两端远端 PCI 地址，通道对应关系稳定且数量与拓扑相符。交换网络或端点未知时只提供每卡聚合 |
| NVIDIA 进程 | NVML ComputeRunningProcesses 或 `nvidia-smi --query-compute-apps`，配合 Linux /proc | 仅含可见计算进程。容器 PID 命名空间、MIG 和访问控制可能限制可见性，UUID 无法映射时放弃不完整的进程表 |
| 昇腾 | `npu-smi info` 的 910A/B 双行表，AICore % 和 HBM 容量 | 使用 HBM-Usage 列，按驱动标注 MB 的容量值作为二进制 MiB 展示，待真机核对。不会拿 Hugepages 或 Memory-Usage 代替 HBM。不推断 NVIDIA 的对应指标 |
| CPU、内存、磁盘与网络 | /proc/stat、meminfo、diskstats、net/dev、loadavg、uptime 和根文件系统 | 最少间隔 5 秒，系统样本单独保留时间。CPU 活动排除 idle 与 iowait，内存已用取总量减 MemAvailable，内存和 Swap 单位 MiB。磁盘容量为根文件系统 GiB。磁盘吞吐取可识别的整块硬件设备扇区差分，网络取非 lo 接口字节差分，单位 MB/s。桥接、虚拟接口可能重复计数，未覆盖全部 RDMA 通信 |

[NVIDIA SMI 官方手册](https://docs.nvidia.com/deploy/nvidia-smi/index.html)给出了 dmon、topo 和 nvlink 各自的指标语义。[昇腾文档中的 910B 示例](https://ascend.github.io/docs/sources/flagscale/index.html)可用于核对双行列布局。

本地 `ts` 是收到该帧时的 Unix 毫秒，原始 JSON 同时保留 `remoteTs`。采集端按顺序查询，因此同一帧各字段的硬件测量窗口不完全同步。Swift 用当前连接内最小的两端时差估计积压，拒绝重复、倒序或比基线迟到超过 3 秒和 1.5 倍采样间隔中较大值的帧。这不能替代跨服务器时钟同步。受网络延迟、命令执行时间或驱动查询开销影响，实际间隔可能偏大。

### NVIDIA 局部故障与驱动兼容

- 默认先读 NVML。遇到部分设备句柄不可用、设备数减少，或某张卡的利用率和显存用量同时缺测时，尝试用同一轮 `nvidia-smi` 读数补齐。合并已有数据须编号一致、UUID 或 PCI 地址至少一项匹配，且其他已知标识无冲突。保留已测得的零值。整行无标识且两项指标均缺失时，可用能识别的行完整替换。发生标识冲突时舍弃补充读数并暂停本帧拓扑展示。
- 不沿用上一帧补卡。若本帧少了上次可见的编号，`note` 会标出缺失编号。NVML 报告数量多于可读卡数、关键指标同时缺失、GPU 查询只有部分行可用时也有提示。此类样本中的进程列表为 `null`，无法据此判断作业退出或空闲。未曾返回过的设备可能无法发现。设备可见性、权限、驱动和硬件都可能导致缺测。
- 旧绑定缺少单项接口或常量时，其余指标仍能读取。绑定整体异常时改用可用的命令行工具，30 秒后重试 NVML。GPU 查询逐级去掉 MIG、ECC、PCIe、时钟和功率等可选字段。进程查询兼容 `used_gpu_memory`、`used_memory` 和不含显存用量的格式。缓存可用的查询格式，失效时立即回退，每 60 秒重新尝试更完整的格式。每条命令超时 3 秒，一组查询已耗时 3 秒后不再尝试其他字段组合。
- `source` 标明本轮设备和进程数据的主要来源。若用到了补充读数，会追加 `nvidia-smi`、`dmon` 或 `nvlink`。Swift 接收端将负数、超过 100 的活动百分比、非正容量或功率上限以及超过已知容量的用量标为缺测。Swap 总量可以为零。

## 验证与扩展

在项目根目录运行以下命令，均使用临时文件和本地进程。

```sh
bash tests/collector.sh
bash tests/store.sh
```

- [Python 回归](../tests/collector_probe.py)包含 NVIDIA 新旧查询字段、部分句柄失效、设备消失与恢复、身份冲突、错误退出的部分输出、MIG、dmon 列序与单位、拓扑与端点变化、计数器差分、昇腾 910A/B 合成样例及 Linux 指标。
- [Swift 连接回归](../tests/collectorBridge.swift)用临时配置、模拟 SSH 子进程及固定 nvidia-smi 输出检验两台主机独立采样、命令参数边界、部分设备缺测、数值边界、错误脱敏、重连、间隔切换和过期样本过滤。该测试不访问真实 SSH 主机。
- [SQLite 回归](../tests/store.swift)覆盖读写、重开、时间边界、容量、主机隔离、去重、分批与取消、命令及 DEMO 隔离。
- 新增采集后端时，在 probe.py 中实现 DeviceProvider 的 sample 与 close，并在 discover 中按设备能力选择。扩展字段需同步调整 ProbeWire 的白名单、TypeScript 契约和缺测测试。默认优先 NVIDIA，没有 NVIDIA 工具时才检查昇腾，混合厂商同机并发采集、DCGM、MIG 实例拆分和 NPU 其他表格版本尚未覆盖。

以上自动化测试使用本机合成数据和管道。四卡环境的实机记录仅在采集端本地保存。尚未在真实跳板机及其他驱动组合中验证，也未测量采集对训练吞吐的影响。
