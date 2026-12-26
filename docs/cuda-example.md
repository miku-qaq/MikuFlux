# 单卡因果 Transformer 的短时训练记录

[profile_cuda.py](../scripts/profile_cuda.py) 运行一段有时限的实际训练，把完成的主机区间逐行发到标准输出。脚本只在显式启动时运行。普通监控、打开检查器和订阅训练事件都不会启动它。

## 先在本机检查 CPU 路径

在项目根目录执行。需要本机已经缓存对应版本的 PyTorch 和 NumPy。CPU 模式隐藏 CUDA 设备，不调用 `nvidia-smi`，每条事件都标记 `device="cpu"` 和独立的 `cpu-test-` 运行标识。

```sh
uv run --offline --no-project --isolated --with torch==2.9.0 --with numpy==2.5.5 \
  python -B -u - --cpu-test < scripts/profile_cuda.py
```

默认 4 步，共 32 条 JSON 行。Mac 上一次 CPU 自测的平均交叉熵依次为 6.402812、6.324408、6.246655、6.169472。四步都使用同一批固定样本。损失下降可用于排查训练闭环，无法说明泛化效果或 GPU 性能。

## 在已分配的单卡上运行

只在已获准独占的物理卡上运行。环境需要支持 Unix 定时器、已安装 CUDA 版 PyTorch、可读的 NVIDIA 驱动状态和与宿主机一致的进程号。由作业环境事先将 `CUDA_VISIBLE_DEVICES` 设置为一张卡的完整 `GPU-` UUID。保留调度器的分配范围。脚本拒绝设备序号、UUID 前缀、多个设备和 MIG 实例，检查失败时直接退出。

在训练机已有脚本时，可在相应的 Python 环境运行以下命令。

```sh
python -B -u scripts/profile_cuda.py --steps 8
```

也可以从本机经标准输入传入脚本。下面的 `TRAINING_HOST` 为已配置并信任的 SSH 别名，非交互式远端环境须已提供正确的 `python` 和 `CUDA_VISIBLE_DEVICES`。命令在本机项目根目录执行。脚本不依赖项目里的记录器。

```sh
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes "${TRAINING_HOST:?}" \
  'python -B -u - --steps 8' < scripts/profile_cuda.py
```

CUDA 默认最多 48 步，`--steps` 接受 1 至 48。时限从参数检查后开始，计入导入 PyTorch、设备检查、同步和输出。18 秒后不再开始新步，20 秒由进程定时器强制终止。实际完成步数以收到的 `Training Step N` 为准。请同时检查退出状态，超时或争用中止前可能已收到部分完整步。

- **启动检查**。在导入 PyTorch 前和打开 CUDA 上下文前，用只读的 `nvidia-smi -q -x -i` 核对 UUID 和进程表。要求可见进程为空、GPU 利用率为 0%、已用显存不超过 64 MiB、可用显存至少 2048 MiB。
- **运行检查**。创建上下文后以及每步前后，要求进程表中只有当前进程的 PID，设备已用显存不超过 1536 MiB。查询超时、必要字段不可读或发现其他进程都会退出。轮询不能锁定设备，也可能漏掉两次检查之间的短暂争用。
- **资源边界**。PyTorch 原生分配器的限额取设备总显存的 10% 与 256 MiB 中较小者。CUDA 上下文和第三方库的开销可能在此限额之外。脚本不修改设备时钟、功率、计算模式或其他进程。
- **文件边界**。数据、模型和优化器状态都在内存中。脚本关闭 Python 字节码及 CUDA、PyTorch 的相关磁盘缓存，拒绝 Python 层的文件写入，不安装包、不保存检查点，也不创建远程事件日志。该保护不覆盖系统驱动和外部运行环境的一切行为。

## 读取与回放

标准输出每行是一条 Chrome Trace 完整区间，`ph="X"`、`cat="user_annotation"`。每步按区间结束顺序输出 Embedding、Causal Attention、MLP、Head、Forward、Backward、Optimizer Step 和 Training Step N。每步集中刷新一次，相邻批次至少间隔 260 毫秒，每秒最多 32 条。步间等待和设备查询时间都在训练步之外。

每条记录都有 `run`、单进程的 `rank=0`、`step` 和 `device`。CUDA 模式保留完整 GPU UUID，以便同机硬件样本匹配。四个前向模块写入 `module`，自注意力和 MLP 同属 `layer=0`。只有训练步父事件记录更新前的 `loss` 和目标 `tokens`。父事件包含子事件的耗时，不能把全部时长直接相加。

**CUDA 原始输出含设备 UUID、进程号、线程号和绝对时间，仅限本地私有分析。** 不要提交到仓库或粘贴到公开记录。标准输出不会自动进入[远程订阅文件](stream.md)。可在本机直接保存为 `.jsonl`，保留标准错误输出供排查。以下示例用 CPU 自测创建仅当前用户可读的临时文件，不覆盖已有记录。

```sh
(
  set -e
  umask 077
  trace_dir=$(mktemp -d)
  uv run --offline --no-project --isolated --with torch==2.9.0 --with numpy==2.5.5 \
    python -B -u - --cpu-test < scripts/profile_cuda.py > "$trace_dir/trace.jsonl"
  printf '%s\n' "$trace_dir/trace.jsonl"
)
```

运行成功后，在「训练追踪 → 导入 Trace」打开输出路径，选择「训练回放」。也可导入 `.jsonl.gz`。点击损失曲线上的点跳到某一步，开启「跳过空白」可略过步间等待，原始时长不变。若从 SSH 收集标准输出，把上例中的 CPU 自测命令换成上面的 SSH 命令，将 `> "$trace_dir/trace.jsonl"` 留在本机命令末尾。

单独的 JSONL 只包含训练事件。若需要连同同期 GPU 采样一起离线查看，使用[远程订阅的联合导出](recording.md#导出后离线核对)。联合文件的内容与隐私范围见[训练事件与硬件联合记录](trace-hardware.md)。

## 模型与计时口径

固定种子 39，词表 512，模型宽度 128，4 个注意力头，单层因果自注意力，MLP 隐藏宽度 512。每步训练 16 条序列，每条预测 128 个下一词，共 2048 个目标。使用 PyTorch 的函数式 AdamW，跨步保留一阶矩、二阶矩和计数器。学习率 0.001，权重衰减 0.01。

`ts` 以训练机 Unix 微秒为基准，`dur` 由单调时钟测量，单位也是微秒。CUDA 初始化传输完成后同步一次，每个被记录区间结束前再等待设备完成。这样主机区间包含提交和等待开销，且同步会改变原本可能发生的重叠。首步也保留，可能包含首次调用开销。脚本没有采集 CUDA kernel 或 CUPTI 数据，无法用这些区间计算 GPU 内核重叠率、推断 SM 占用率或估算未插桩训练的吞吐量。
