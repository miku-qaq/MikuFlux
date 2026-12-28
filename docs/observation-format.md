# 无需改动训练代码的模型与进度观察

MikuFlux 可以从已有的启动参数和训练日志中提取模型信息。训练程序无需安装记录器。这里展示**命令行声明的配置、日志输出的配置和最近一次有明确步号的进度**。若该行还写明了阶段和层索引，可以看到那条记录对应的层。仅凭这些信息无法确认采样瞬间的 GPU 算子、执行顺序或每一层的耗时。

[observation.py](../native/observation.py) 只处理调用方提供的字节，不访问文件、环境变量、网络或其他进程。设备进程筛选、PID 与启动时间核对、同用户校验、文件类型和读取范围由 [probe.py](../native/probe.py) 负责。解析器只输出下列固定类别、数值和作业摘要，无法识别的字段留空。原始参数、目录、模型仓库名、日志行和日志中其他键值不会作为解析结果返回。即使只保留配置和损失，这些数值也可能包含作业信息。

## 启动参数

`observation_args(data)` 接受不超过 16 KiB、以 NUL 分隔并以 NUL 结束的完整 UTF-8 命令行。末尾截断或解码失败时不返回部分结果。按真实参数边界读取 `--key value` 和 `--key=value`，键名中的下划线和连字符等价。独立的 `--` 结束选项解析。不会解析 shell 字符串、Python `-c` 内容或外部配置文件。

例如，以下命令行片段表示 32 层、宽度 4096、32 个注意力头、序列长度 2048 和张量并行度 2。缺少的并行维度保持未知。

```text
python pretrain_gpt.py --num-layers 32 --hidden-size 4096 --num-attention-heads 32 --seq-length=2048 --tensor-model-parallel-size 2
```

- 可执行文件、Python 脚本入口或 `python -m` 模块可以标明 `Megatron`、`DeepSpeed`、`torchrun`、`Transformers`、`Accelerate`、`PyTorch`、`UniAP`。例如 `torch.distributed.run` 显示为 torchrun，`run_clm.py`、`run_qa_no_trainer.py` 与 `run_image_classification.py` 显示为 Transformers，`uniap.train`、`uniap_train.py`、`train_uniap.py` 显示为 UniAP。入口优先，未识别时可用启用的 `--deepspeed` 标记或指向 JSON 的 `--deepspeed_config` 参数。显式关闭时不使用后两种线索。不会打开参数中指定的文件。普通 Python 进程、目录名或 `train.py` 本身不能证明框架。
- **模型族**。只读取 `--model`、`--model-name`、`--model-type`、`--model-id`、`--model-path`、`--model-family`、`--model-name-or-path`、`--pretrained-model-name-or-path`、`--hf-model-name-or-path`、`--hf-model-id`、`--base-model`、`--base-model-name-or-path`、`--hf-model-name`、`--hf-model`、`--model.name`、`--arch`、`--architecture` 的值。路径只检查最后一段。识别范围为 Llama、Qwen、Mixtral、Mistral、GPT、BERT、DeepSeek、T5、Gemma、Falcon、Baichuan、Bloom、GLM、OPT、ViT、ResNet 和 Stable Diffusion。没有显式模型选项时，`pretrain_gpt.py`、`pretrain_bert.py`、`pretrain_t5.py` 提供入口级的 GPT、BERT、T5 分类。模型族只是名称线索，不会把名称中的规模数字换成参数量、层数或专家数。

以下选项省略前缀 `--`。数值只接受正十进制整数。多个别名给出矛盾值或其中一项无效时，省略该字段，保留其他独立字段。单层模型字段也支持 `--model.` 与 `--model_config.` 前缀，例如 `--model.num_layers=32`、`--model_config.hidden_size=4096`。这两组前缀不用于解析全局 Rank 或作业身份。

| 输出 | 支持的选项 |
|---|---|
| 层数 `layers` | `num-layers`、`num-hidden-layers`、`n-layer`、`n-layers`、`num-transformer-layers` |
| 隐藏宽度 `hidden` | `hidden-size`、`d-model`、`n-embd`、`model-dim`、`transformer-hidden-size` |
| 注意力头数 `heads` | `num-attention-heads`、`num-heads`、`n-head`、`n-heads`、`attention-heads`、`transformer-num-attention-heads` |
| 专家数 `experts` | `num-experts`、`num-local-experts`、`n-routed-experts`、`moe-num-experts`、`num-moe-experts` |
| 序列配置 `seq` | `seq-length`、`sequence-length`、`seq-len`、`max-seq-length`、`max-seq-len`、`model-max-length`、`block-size`、`cutoff-len`、`seqlen`、`max-seqlen`、`max-sequence-length`、`training.seq-len` |
| 张量并行 `tp` | `tensor-model-parallel-size`、`tensor-parallel-size`、`tp-size`、`tp`、`tensor-parallel-degree`、`parallelism.tensor-parallel-degree` |
| 流水线并行 `pp` | `pipeline-model-parallel-size`、`pipeline-parallel-size`、`pp-size`、`pp`、`pipeline-parallel-degree`、`parallelism.pipeline-parallel-degree` |
| 数据并行 `dp` | `data-parallel-size`、`data-parallel-world-size`、`dp-size`、`dp`、`data-parallel-degree` |
| 专家并行 `ep` | `expert-model-parallel-size`、`expert-parallel-size`、`ep-size`、`ep`、`expert-parallel-degree`、`parallelism.expert-parallel-degree` |
| 上下文并行 `cp` | `context-parallel-size`、`cp-size`、`cp`、`context-parallel-degree`、`parallelism.context-parallel-degree` |
| 批量配置 `batch` | `global-batch-size`、`train-batch-size`、`batch-size`、`training.global-batch-size` |

隐藏宽度、序列配置和批量上限为 2³⁰，其他整数配置上限为 65,536。各项按原标记记录。例如 `--parallelism.tensor_parallel_degree=2` 可识别为张量并行度 2，数据并行分片数、复制数和路由 top-k 不用于反推并行度或专家数。本地专家数不会乘以并行度，序列上限无法证明每条输入的实际长度。批量的具体含义取决于训练程序。微批和每设备批量不用于推算全局批量。不会从 `world_size` 或 `nproc_per_node` 推算并行策略。

## 全局 Rank 与作业标记

只使用同账号 GPU 进程自身的显式参数。下列两行模拟同一次启动的两个进程片段，旨在说明识别条件。请以训练脚本实际支持的参数为准。

```text
--global-rank 0 --world-size 2 --run-id experiment-20261227
--global-rank 1 --world-size 2 --run-id experiment-20261227
```

- 全局进程序号 `--rank` 或 `--global-rank` 从 0 开始，必须小于 `--world-size`。总数限定在 2 至 65,536。两者缺一、越界或相互矛盾时，全部分组字段留空。不会将 `local_rank`、节点序号或每节点进程数作为全局数据。
- 跨主机关联还要求可区分本次运行的 `--run-id`、`--rdzv-id` 或 `--distributed-run-id`。值限 12 至 128 位 ASCII 字母、数字和 `._-`，首位为字母或数字，并且至少有一个字母和一个数字。固定短名称及矛盾标记会被忽略。请确保每次启动的 ID 唯一，复用标记可能使同时运行的不同作业难以区分。
- 探针在远端用 BLAKE2s 生成 12 字节摘要，以 24 位小写十六进制字符串回传。相同输入可以关联，摘要不保证匿名。不开启本账号识别时不生成这组数据。只有环境变量提供 Rank 和作业 ID 的进程不会据此自动合并。

多个进程共写同一个日志时，不能把同一条训练进度算到所有进程头上。探针将记录中明确写出的全局 Rank 与当前进程的启动参数核对。来源一致时给出 `stepScope=matched`，明确指向另一 Rank 时为 `mismatch`。例如同一行 `[Rank 0] step 12 | loss=2.1` 在 Rank 0 上可以参与各进程的步号比较，Rank 1 只能将它作为共享日志中的进度来看。没有 Rank 标记、只有本地 Rank、多个来源相互矛盾、序号越界或日志声明的进程总数不符时，不给出归属。日志从不用于补填进程的 Rank。

字典中可以同时给出 `global_rank` 和 `local_rank`。例如 `{"global_rank":2,"local_rank":0,"world_size":4,"step":7}` 属于全局 Rank 2，不能据此更新全局 Rank 0 的步号。若只有 `rank` 与 `local_rank` 而没有明确的 `global_rank`，则留作未核实。方括号内只接受完整的 Rank 标记，`[local rank 0: node 1]`、`[data parallel rank 0: group 1]` 等说明文字不能提供全局归属。

## 日志里的模型配置

若进度记录之前的同一日志尾部有完整 `Model config …Config` 或 `model_config` JSON 对象，或以 `--- arguments ---` 开始、以 `--- end of arguments ---` 结束的 Megatron 点线参数表，探针可以补充缺失的维度。示例如下。

```text
Model config Qwen2Config {
  "model_type": "qwen2",
  "num_hidden_layers": 32,
  "hidden_size": 4096,
  "num_attention_heads": 32
}
step=12 | phase=forward | layer_idx=0
```

模型族、层数、隐藏宽度和注意力头数中至少两项可识别才采用配置。只取顶层白名单字段。若 `architectures` 列表只有一个可识别的架构名，例如 `GPTNeoXForCausalLM`，可用于识别模型族。如果它与 `model_type` 冲突，丢弃本组日志配置。配置与启动参数冲突时同样丢弃整组日志配置，命令行自身有矛盾的字段也不会从日志补齐。日志中的作业标记不用于分组。最终 `config=true` 表示至少一项配置来自该日志。运行时间校验不通过时，桌面端丢弃本次日志进度及由两种来源合并的配置。

仍然只读已有标准输出或标准错误指向的合规日志，范围是每个文件末尾 32 KiB。配置超出窗口、只写在配置文件中、或输出为管道时，无法从该来源取得维度。复用日志文件、多个进程共写时，配置与当前运行的对应关系仍有不确定性。

## 日志进度

`observation_log(data, rank=None, world=None)` 接受最多 32 KiB 的 UTF-8 日志尾部。调用方先去掉开头可能不完整的一行，传入从本进程启动参数取得的全局 Rank 和进程总数。只检查已用 LF 或 CRLF 结束的行，单行最多 4096 字节。跳过过长、无效或未结束的行。回车重绘的进度条只保留最后一个片段。可以识别常见的时间、日志级别、Rank 前缀和 ANSI 颜色码。

以下每行是一个独立的合成示例。

```text
iteration  7/ 100 | consumed samples: 224 | learning rate: 2.0E-05 | lm loss: 3.12 | loss scale: 1024
[INFO] [Rank 0] step=8, skipped=0, lr=[2e-05]
{'global_step': 9, 'loss': 3.08, 'grad_norm': 0.6, 'learning_rate': 2e-05, 'epoch': 0.2}
{"current_steps":10,"total_steps":100,"loss":3.05,"lr":0.00002}
Epoch 1/2, Step [11/100] - Loss: 3.01 - LR: 2e-5
[rank0]: {'train/global_step': 12, 'train/loss': 3.0, 'train/learning_rate': 2e-5}
[Epoch 1/2][Step 13/100]: Loss 2.99 (3.04) | LR: 0.00002
{"step":14,"phase":"backward","layer_index":31}
step=15 | phase=optimizer
[global_step=16] {'loss': 2.93, 'grad_norm': 0.2, 'learning_rate': 2e-5, 'epoch': 0.16}
Training steps: 17%|##        | 17/100 [00:06<00:28, 2.90it/s] {'loss': 2.89, 'epoch': 0.17}
18%|##        | 18/100 [00:06<00:28, 2.90step/s, loss=2.87, lr=2e-5]
[INFO] [timer.py:260:stop] epoch=0/micro_step=76/global_step=19, RunningAvgSamplesPerSec=64
INFO:megatron.training.training:iteration 20/100 | lm loss: 2.81 | learning rate: 2e-5
```

从末尾向前选择最近一条可识别的完整记录。**必须在该行明确写出步号**。其余字段只从同一行提取，不从前一行补损失、学习率或总步数。只有 epoch 和 loss 的 Trainer 输出无法匹配到具体一步。单独的进度条、未标明 step 或 iteration 的 `Epoch: [2][10/100]` 与样本计数均会跳过。显式标明验证、评估或测试的行会被跳过。嵌套字典不参与解析。括号内的平均值不覆盖当前值，例如上例读取 2.99。遇到多个步号、重复指标、总步数小于当前步号等冲突时，放弃该条记录。多进程共写时始终按文件内最近一条可识别进度核对来源，不向前查找更早的同 Rank 步号冒充最新进度。

Trainer 的损失字典本身可能没有步号。如果同一行明确写了 `Step 16/100` 或 `[global_step=16]`，可以采用该步号。对 tqdm 进度条，要求当前步、总步数和百分比一致，还要有 `Training steps` 等明确标签或 `step/s`、`s/step` 等步数单位。损失必须出现在同一段进度条的后缀或紧随其后的字典里。普通 `it/s` 可能在计数批次或样本，缺少步数标签时留空。回车重绘之前的旧值、相邻行、仅有 epoch 的记录均不会用来推算步号。

对 DeepSpeed 的 `epoch=…/micro_step=…/global_step=…` 计时行，只取最后的全局步号。上例是第 19 步，损失未知。带 `skipped` 计数的 `steps=…` 进度行也能识别。单独的 `steps=…` 可能指计划总步数，不能确定当前进度。

- `step` 为非负整数，支持 step、global_step、iteration、iter 等。平铺字典还可用 train_step、current_step、current_steps。支持 `train/step` 和 `train/global_step` 字典键。
- `total` 为正整数，支持步号后的 `/总步数`、`of 总步数`、total_steps、max_steps、train/total_steps、train/max_steps、total_iterations、train_iters 等。步号和总步数最大为 2⁵³−1。
- `loss` 接受 loss、lm loss、train_loss、train/loss、train/lm_loss 等。loss scale 和辅助损失不会当作主损失。
- `lr` 接受 lr、learning_rate、learning rate、train/lr 或 train/learning_rate。DeepSpeed 的 `lr=[单一数值]` 可读取，多组学习率不会合成一个值。
- `phase` 只取同一步明确输出的 forward、backward、optimizer 或 optimizer_step。缺少阶段时不根据损失或利用率推断。重复或未知阶段、记录中标注的 Rank 无法与该进程的全局 Rank 核对一致时，保留步号和合法指标，隐藏阶段和层。
- 前向或反向记录中的 `layer_idx` 和 `layer_index` 按从 0 开始的整数处理，允许 0 至 65,535。已知总层数时，索引必须小于总层数。不会把含义不明确的 `layer`、优化器更新或其他行的层号合并进来。
- 损失与学习率支持十进制和科学计数法，必须有限且位于 0 至 10¹² 之间。零值按原值保留。结构化日志仅识别单行平铺的 JSON 风格或 Python 单引号字典，不执行其中的表达式。

日志文件的修改时间可能晚于所选行。训练程序缓冲、文件复用和多进程共写都会影响可见内容。日志中的步号无法确定硬件采样时刻正在执行的算子。需要精确区间时，使用[训练事件记录](recording.md)。

## 连接后的训练步曲线

**曲线按训练步号排列。** 第一次观察到该进程的合规日志时，采集端仅为曲线记下文件位置。此后只采用同一进程、同一文件在连接后新写入的完整日志行。连接前的日志仍可用于上面的最近一次进度和配置识别，不会批量补成曲线。每次读取仍限文件尾部 32 KiB。若文件发生替换、截断或新旧片段边界无法核对，采集端不能直接把两段拼在一起。

单行入口 `observation_line(data, rank=None, world=None)` 只接受一条以 LF 或 CRLF 结束的记录，采用与最近进度相同的检查，不查找之前的配置。曲线入口 `observation_series(data, rank=None, world=None)` 在调用方已核对的字节范围内从后向前扫描，最多保留 32 个不同步号，再按从旧到新的顺序返回。

- 每个点只含 `step` 及同一行可用的 `loss`、`lr`。同一步重复出现时以最新一行整体替换，不能从早一行补字段。例如第 12 步先输出损失，随后只输出学习率，曲线上第 12 步只保留学习率。间隔几个训练步才写一次的日志不会插值。
- 已声明分布式身份时，只采用全局 Rank 可以核对且 `stepScope=matched` 的记录。共享日志里其他 Rank 的行和无法核对来源的行都不会并入曲线。没有分布式身份时只保留不含 Rank 标记的记录。
- 当前运行的步号回退、明确的训练启动或恢复标记、新的模型配置、前后总步数不一致，以及较早声明的总步数小于最新步号，都会截断旧序列。仅凭日志无法识别所有静默重启。
- 日志不提供每一步的精确发生时间。曲线不以文件修改时间或硬件采样时间给这些点定位，也不把这些点当成 GPU 事件来计算时长或吞吐。

## 日志顺序回放

`events` 与训练步曲线使用同一次读取、相同的连接起点和 Rank 校验。它按文件顺序保留最近窗口内最多 32 条有明确阶段或完整专家派发的记录。扫描遇到 32 个不同步号、32 KiB 尾部边界或运行边界时停止。同一步可以有多条记录，重复行也保留。只有标量的较新一行可以更新 Loss，不能给之前的阶段补充耗时。

例如，下面同一步中的两次层操作和优化器更新会各占一个位置。末行只更新步号曲线。日志中的索引 3 在界面上显示为第 4 层。

```text
[rank0] step=10 phase=forward layer_idx=3
[rank0] step=10 phase=backward layer_idx=3
[rank0] step=10 phase=optimizer
[rank0] step=10 loss=1.2
```

- 首次读取只确定起点。后续完整记录中的显式 `run_id`、`rdzv_id` 或 `distributed_run_id` 可用于截断不同作业的历史。它们不会从日志补入进程身份。已知启动参数中的作业标记与最新一行显式标记相冲突时，放弃该进度。识别到新的启动或恢复标记后，旧阶段不再作为最新阶段显示。
- 拖动或用方向键定位，空格播放或暂停，Home、End 分别前往首条和末条。Esc 回到末条。手动回放按文件顺序推进，1× 时每条停留约 950 毫秒，速度可调至 0.5×、2× 或 4×。右侧「阶段采样」按采样定位。
- 打开实时「跟随日志」时，若任务、Rank 和模型层数一致，文件时间前进且步号没有回退，优先从与上一批重叠的末尾之后开始播放。窗口已经滚动到找不到重叠部分时，只跟随更大的步号。不会把同一批日志重复演示为新进度。新批次到来会中止未播完的旧批次。手动拖动后可点击「跟随日志」恢复。
- 「训练步」列出当前任务最近至多 64 个有记录的步号。对同一步，优先选择事件最多的单次采样，依次用已记录层数、优化器记录、Loss 是否存在和采样新旧打破平局。同一步不会拼接不同文件读取结果。空白不代表相应操作没有执行。
- 点击一列时，硬件游标定位到提供该列的采样，日志游标从这步的第一条可见记录开始。已显示的步列表保持可选，便于跨步对照。点「连续回放」按步号逐个播放有事件的列。若本步最后一条记录是前向或反向，不会补播其他阶段。硬件时钟与日志顺序彼此独立。
- 日志记录与硬件采样均可能缺失。没有相应字段时不推演每层执行、并行分组或通信时间。查看真实区间需使用已有的[事件记录](recording.md)。

## MoE 单条派发记录

如果已有训练日志按下列格式记录专家派发，任务孪生可显示最近一条进度记录中明确给出的派发信息。下面的合成样例表示全局 Rank 0 在第 12 步向全局 Rank 1 上编号为 5 的专家派发 64 个 Token。

```json
{"step":12,"event":"moe_dispatch","rank":0,"expert_id":5,"peer_rank":1,"tokens":64}
```

- 要求整行是无前缀的平面 JSON 对象，使用双引号，`event` 必须为 `moe_dispatch`。步号键可用 `step` 或 `global_step`，源进程键可用 `rank` 或 `global_rank`，每类只可出现一个。可附带 `world_size`、`total`、`loss`、`lr`。其他字段、重复键、嵌套值、混入阶段或层号时不显示派发。
- 源 Rank 必须与本进程启动参数声明的全局 Rank 一致，且启动参数有有效的 `world_size`。日志可选的 `world_size` 也要一致。目标 `peer_rank` 在 0 至 `world_size - 1` 之间，可等于源 Rank。没有作业标记时依然可查看该条记录，无法据此把目标 Rank 映射到另一台主机的具体进程。
- `expert_id` 原样显示 0 至 65,535 范围内的编号。训练脚本可能使用本地专家编号，不能用单卡专家数推断全局编号。Token 数量 `tokens` 范围是 0 至 2,147,483,647，零表示该记录明确报告了零个 Token。以上字段要求十进制整数，不接受浮点数、布尔值或数字字符串。
- 最新进度只取当前行的派发，日志顺序回放可逐条查看同一窗口中更早的派发，不在日志行之间补字段，也不对重复读取的文件尾部计数求和。文件持续写入时，中间事件可能被跳过。无法由此得到完整路由分布、实时通信频率、网络吞吐或 GPU 的实际执行时长。

## 本地检查

在项目根目录执行 `python3 -I -B tests/observation.py`。测试使用构造的参数和日志字节，不读取真实进程或训练日志。
