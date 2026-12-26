# 训练事件从哪里来

在 **训练追踪** 中可以直接跑一个本机模型，也可以回放三个已录制的分布式作业。右上方的 **采样历史** 返回普通硬件时间线。两条数据路径彼此独立。只有训练端提供了对应的事件，才能核对训练阶段、微批和专家分配。

## 在本机查看分布式训练

以下作业都用 PyTorch 2.9.0、CPU 和本机回环接口上的 Gloo 实际执行。数据是固定种子生成的随机 token。每份记录都已去掉预热步、绝对时间和系统标识，文件里的 PID 与 TID 仅表示逻辑泳道。打开随附记录不需要安装 PyTorch。播放时在左上方下拉框中切换案例。

| 打开的案例 | 值得观察的位置 | 实际测量 |
|---|---|---|
| [MoE](../src/recordings/gloo-moe.json) | 点击 Token 路由图的曲线，再展开「模型标注」查看单一来源的专家分布 | 两个进程、四个专家、Top-1。专家分片与共享梯度归约共用两个进程。每步每个来源各处理 64 个 token |
| [张量并行](../src/recordings/gloo-tp.json) | 选择一次 All-Reduce，切到事件分析查看两个 Rank 的主机调用区间 | MLP 维度 96 各分 48。每步每个 Rank 在前向、反向各归约一次 |
| [流水线并行](../src/recordings/gloo-pp.json) | 从按 Rank 切为按微批，定位激活发送和梯度返回 | 两个流水线阶段，每步四个微批 |

MoE 例子分别打包各专家的输入，按目标进程交换计数与激活，执行本地专家，再把结果按相反顺序送回，恢复原 token 顺序。反向传播通过对应的逆向交换返回梯度。共享权重的梯度在两个进程间归约，专家权重只在所属进程上更新。预热步用同权重的四个本地专家逐项核对分布式前向结果，最后检查两份共享权重相同。该例的 EP 和 DP 使用同一对进程，不构成四进程网格。

跨 Rank 图只累加可见范围中明确标注的 MoE Dispatch。按运行、组、层和训练步分组，以目标 Rank 和专家编号共同标识目的端。线宽编码分发次数，鼠标悬停读数，点击跳转至该线的第一条分发事件。分组或时间窗口不全时只统计已报告记录。Top-k 的同一个 token 可有多次分发。显式标零和未上报不同。图会在来源或目的端超过 12 个、边数超过 128 条时提示缩小范围。线条不描述物理路径或网络带宽。

**本次随附 MoE 第一训练步** 的两行是 Rank 0 向两端分别分发 23、41 次，Rank 1 分别分发 36、28 次，合计 128 次，跨 Rank 77 次。可用这个数检查筛选和跳转。Loss 折线按来源分开，紧凑区只画前两个带 Rank 的来源，每条最多最近 48 个值。点击圆点定位到对应记录。多 Rank 的损失没有做平均。

记录中的 All-to-All、All-Reduce 和 Send/Receive 都是带计时的主机调用，可能含调度和等待。没有 GPU kernel 时，GPU 计算通信重叠率留空。完整模型与分片计算的数值对照见[张量和流水线并行复现](parallel-example.md)。

## 从源码复现实测记录

在仓库根目录运行。使用独立 Python 环境，不需要 GPU、训练集、远端或额外进程管理器。输出写到本地 `build/distributed`。复跑不会覆盖仓库带的样例，耗时会随机器、调度和测量开销变化。

```sh
uv run --no-project --isolated --with torch==2.9.0 --with numpy==2.5.5 python -B scripts/profile_moe.py
uv run --no-project --isolated --with torch==2.9.0 --with numpy==2.5.5 python -B scripts/profile_parallel.py
```

## 订阅自己的远程训练

1. 如需同时观察硬件，先在总览连接目标服务器。单独订阅事件也可以工作。两者需要各自的 SSH 连接。
2. 训练程序已有兼容事件文件时，跳到第 4 步。否则，仅对自己允许修改的作业，在 **训练追踪 → 远程订阅 → 保存 Python 记录器** 获取 [mikuflux_events.py](../scripts/mikuflux_events.py)。应用只把文件保存到你选定的本机位置。记录器需要 Python 3.8+，只依赖标准库。
3. 在训练环境里将它放到 Python 的导入路径。启动单机作业前，在启动器所在的终端执行一次 `export MIKUFLUX_RUN_ID="$(python3 -c 'import uuid; print(uuid.uuid4())')"`。多个进程继承同一值。每个 rank 各打开一个 Recorder。同一次训练使用相同的 run 名，每次新启动使用新名字。下例展示接入位置，沿用你的训练代码、优化器、数据和 rank。不要把文件路径、密钥和原始输入放到标签里。

```python
import os
from mikuflux_events import Recorder

with Recorder(run=os.environ["MIKUFLUX_RUN_ID"], rank=rank) as log:
    for step, batch in enumerate(loader):
        with log.span(f"Training Step {step}", step=step):
            optimizer.zero_grad(set_to_none=True)
            with log.span("Forward", step=step):
                loss = model(**batch).loss
            with log.span("Backward", step=step):
                loss.backward()
            with log.span("Optimizer Step", step=step):
                optimizer.step()
```

4. 在桌面应用中选择 SSH 别名并点 **开始订阅**。程序只读这台主机当前用户的 `~/.local/share/mikuflux/events.jsonl`。不会从应用中安装、启动或注入训练。若文件还不存在，界面等到写入才展示数据。启动会读尾部已有记录，注意区分事件结束时间和本机收到数据的时间。
5. 选择 run 固定任务，点 **冻结并分析** 保留当前快照，同时继续接收后续事件。点 **继续跟随** 回到最新批次。导出只包含当前任务的快照或可见缓存。离开训练页或进入 DEMO 时停止订阅。点击 **定位到数字孪生** 同样会离开订阅页。

训练记录按区间结束后写入，约每秒读取一批。应用显示最近完成的区间，三维截面选在该区间内。已写入的主机事件不能证明此刻 GPU 正在执行相同的工作。GPU 异步执行时主机区间可能只覆盖提交操作。此记录器不强制同步设备。只有训练代码已经有可用标量时才建议写入 loss，额外调用 GPU 张量的 `.item()` 可能改变训练时序。

要看到具体层，需在对应的实际模块调用外写 `log.span("Causal Attention", step=step, layer=i, module="Attention")` 等标注。对实际分发操作写 `log.span("MoE Dispatch", step=step, layer=i, module="MoE", group=group_name, parallel="EP", peer=dst_rank, expert=expert_id, tokens=n)`。每次分发只标一次，不能把多个重复的外围计时区间都算作 token 分配。

若已确认进程使用哪一张物理 GPU，可以把该卡完整的 NVIDIA UUID 作为 `Recorder(..., device=physical_gpu_uuid)` 的参数。在事件详情中以区间起点定位，在跟随模式下以当前显示事件的中点定位，回放中沿用时间指针。只有该时刻的采样与事件中唯一的 UUID 完全匹配才会聚焦到单卡。同一时刻有多个设备时可先按设备筛选。Rank、局部设备序号、MIG 实例和缺失值均不用于推测物理卡号。导出时注意 UUID 属于设备标识。

### 开销和边界

- 记录器追加单行 JSON，输出文件仅对当前用户开放。每个进程独立打开文件，适用于本机文件系统。记录器默认在文件达到 32 MiB 时停止追加，不替你清空或删除已有记录。可检查 `log.error`、`log.written` 和 `log.dropped`。生产环境先对小范围作业测量开销，避免在每个细粒度算子上打点。默认遇到文件锁争用时跳过当前事件并增加 `dropped`，应用无法统计未写出的行。两个离线样例显式使用 `strict=True` 等待文件锁。存储操作本身仍可能阻塞训练。请使用本地文件系统。
- 订阅每轮最多读取尾部 256 KiB，单批最多 256 行、128 KiB。界面在内存保留最近 4,096 条，丢弃、窗口淘汰和文件重置分开提示。建议按需选择记录步，控制所有 rank 的合计速率。订阅缓存不进 SQLite，文件名轮换或重连会重置窗口。
- 只有该主机已载入的硬件样本具有原始远端时间，且位于事件指针之前一个采样间隔以内，才提供定位按钮。时间倒退或重复时取消关联。设备读数来自订阅主机。读取器过滤带有其他节点名称的记录。共享家目录里的旧格式记录或不同机器同名时无法确认写入来源。不同主机时钟未对齐。
- 文件协议、权限校验及错误状态见[远程订阅协议](stream.md)。
