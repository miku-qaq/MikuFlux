# 无需改动训练代码的模型与进度观察

MikuFlux 可以从已有的启动参数和训练日志中提取少量模型信息。训练程序无需安装记录器。这里展示的是**命令行声明的配置**和**最近一条可识别的训练进度**。无法由此还原实际算子顺序、每一层的耗时或哪个训练阶段正在使用 GPU。

[observation.py](../native/observation.py) 只处理调用方提供的两段字节，不访问文件、环境变量、网络或其他进程。设备进程筛选、PID 与启动时间核对、同用户校验、文件类型和读取范围由 [probe.py](../native/probe.py) 负责。解析器只输出下列固定类别与数值，无法识别的字段留空。原始参数、目录、模型仓库名、日志行和日志中其他键值不会作为解析结果返回。即使只保留配置和损失，这些数值也可能包含作业信息。

## 启动参数

`observation_args(data)` 接受不超过 16 KiB、以 NUL 分隔并以 NUL 结束的完整 UTF-8 命令行。末尾截断或解码失败时不返回部分结果。按真实参数边界读取 `--key value` 和 `--key=value`，键名中的下划线和连字符等价。独立的 `--` 结束选项解析。不会解析 shell 字符串、Python `-c` 内容或外部配置文件。

例如，以下命令行片段表示 32 层、宽度 4096、32 个注意力头、序列长度 2048 和张量并行度 2。缺少的并行维度保持未知。

```text
python pretrain_gpt.py --num-layers 32 --hidden-size 4096 --num-attention-heads 32 --seq-length=2048 --tensor-model-parallel-size 2
```

- **启动入口**。根据可执行文件、Python 脚本入口或 `python -m` 模块识别 `Megatron`、`DeepSpeed`、`torchrun`、`Transformers`、`Accelerate`、`PyTorch`。例如 `torch.distributed.run` 显示为 torchrun，`run_clm.py` 显示为 Transformers。入口优先，未识别时可用启用的 `--deepspeed` 标记。普通 Python 进程本身不能证明框架。
- **模型族**。只读取 `--model`、`--model-name`、`--model-type`、`--model-id`、`--model-path`、`--model-family`、`--model-name-or-path`、`--pretrained-model-name-or-path`、`--hf-model-name-or-path`、`--hf-model-id`、`--base-model`、`--base-model-name-or-path`、`--hf-model-name`、`--hf-model`、`--model.name`、`--arch`、`--architecture` 的值。路径只检查最后一段。识别范围为 Llama、Qwen、Mixtral、Mistral、GPT、BERT、DeepSeek、T5、Gemma、Falcon、Baichuan、Bloom、GLM、OPT、ViT、ResNet 和 Stable Diffusion。没有显式模型选项时，`pretrain_gpt.py`、`pretrain_bert.py`、`pretrain_t5.py` 提供入口级的 GPT、BERT、T5 分类。模型族只是名称线索，不会把名称中的规模数字换成参数量、层数或专家数。

以下选项省略前缀 `--`。数值只接受正十进制整数。多个别名给出矛盾值或其中一项无效时，省略该字段，保留其他独立字段。

| 输出 | 支持的选项 |
|---|---|
| 层数 `layers` | `num-layers`、`num-hidden-layers`、`n-layer`、`n-layers` |
| 隐藏宽度 `hidden` | `hidden-size`、`d-model`、`n-embd`、`model-dim` |
| 注意力头数 `heads` | `num-attention-heads`、`num-heads`、`n-head`、`n-heads`、`attention-heads` |
| 专家数 `experts` | `num-experts`、`num-local-experts`、`n-routed-experts`、`moe-num-experts`、`num-moe-experts` |
| 序列配置 `seq` | `seq-length`、`sequence-length`、`seq-len`、`max-seq-length`、`max-seq-len`、`model-max-length`、`block-size`、`cutoff-len`、`seqlen`、`max-seqlen`、`max-sequence-length`、`training.seq-len` |
| 张量并行 `tp` | `tensor-model-parallel-size`、`tensor-parallel-size`、`tp-size`、`tp`、`tensor-parallel-degree`、`parallelism.tensor-parallel-degree` |
| 流水线并行 `pp` | `pipeline-model-parallel-size`、`pipeline-parallel-size`、`pp-size`、`pp`、`pipeline-parallel-degree`、`parallelism.pipeline-parallel-degree` |
| 数据并行 `dp` | `data-parallel-size`、`data-parallel-world-size`、`dp-size`、`dp`、`data-parallel-degree` |
| 专家并行 `ep` | `expert-model-parallel-size`、`expert-parallel-size`、`ep-size`、`ep`、`expert-parallel-degree`、`parallelism.expert-parallel-degree` |
| 上下文并行 `cp` | `context-parallel-size`、`cp-size`、`cp`、`context-parallel-degree`、`parallelism.context-parallel-degree` |
| 批量配置 `batch` | `global-batch-size`、`train-batch-size`、`batch-size`、`training.global-batch-size` |

隐藏宽度、序列配置和批量上限为 2³⁰，其他整数配置上限为 65,536。各项按原标记记录。例如 `--parallelism.tensor_parallel_degree=2` 可识别为张量并行度 2，数据并行分片数、复制数和路由 top-k 不用于反推并行度或专家数。本地专家数不会乘以并行度，序列上限无法证明每条输入的实际长度。批量的具体含义取决于训练程序。微批和每设备批量不用于推算全局批量。不会从 `world_size` 或 `nproc_per_node` 推算并行策略。

## 日志进度

`observation_log(data)` 接受最多 32 KiB 的 UTF-8 日志尾部。调用方先去掉开头可能不完整的一行。只检查已用 LF 或 CRLF 结束的行，单行最多 4096 字节。跳过过长、无效或未结束的行。回车重绘的进度条只保留最后一个片段。可以识别常见的时间、日志级别、Rank 前缀和 ANSI 颜色码。

以下每行是一个独立的合成示例。

```text
iteration  7/ 100 | consumed samples: 224 | learning rate: 2.0E-05 | lm loss: 3.12 | loss scale: 1024
[INFO] [Rank 0] step=8, skipped=0, lr=[2e-05]
{'global_step': 9, 'loss': 3.08, 'grad_norm': 0.6, 'learning_rate': 2e-05, 'epoch': 0.2}
{"current_steps":10,"total_steps":100,"loss":3.05,"lr":0.00002}
Epoch 1/2, Step [11/100] - Loss: 3.01 - LR: 2e-5
[rank0]: {'train/global_step': 12, 'train/loss': 3.0, 'train/learning_rate': 2e-5}
[Epoch 1/2][Step 13/100]: Loss 2.99 (3.04) | LR: 0.00002
```

从末尾向前选择最近一条可识别的完整记录。**必须在该行明确写出步号**。其余字段只从同一行提取，不从前一行补损失、学习率或总步数。只有 epoch 和 loss 的 Trainer 输出无法匹配到具体一步。单独的进度条、未标明 step 或 iteration 的 `Epoch: [2][10/100]` 与样本计数均会跳过。显式标明验证、评估或测试的行会被跳过。嵌套字典不参与解析。括号内的平均值不覆盖当前值，例如上例读取 2.99。遇到多个步号、多个 Rank 前缀指向不同记录、重复指标、总步数小于当前步号等冲突时，放弃该条记录。

- `step` 为非负整数，支持 step、global_step、iteration、iter 等。平铺字典还可用 train_step、current_step、current_steps。支持 `train/step` 和 `train/global_step` 字典键。
- `total` 为正整数，支持步号后的 `/总步数`、`of 总步数`、total_steps、max_steps、train/total_steps、train/max_steps、total_iterations、train_iters 等。步号和总步数最大为 2⁵³−1。
- `loss` 接受 loss、lm loss、train_loss、train/loss、train/lm_loss 等。loss scale 和辅助损失不会当作主损失。
- `lr` 接受 lr、learning_rate、learning rate、train/lr 或 train/learning_rate。DeepSpeed 的 `lr=[单一数值]` 可读取，多组学习率不会合成一个值。
- 损失与学习率支持十进制和科学计数法，必须有限且位于 0 至 10¹² 之间。零值按原值保留。结构化日志仅识别单行平铺的 JSON 风格或 Python 单引号字典，不执行其中的表达式。

日志文件的修改时间可能晚于所选行。训练程序缓冲、文件复用和多进程共写都会影响可见内容。日志中的步号无法确定硬件采样时刻正在执行的算子。需要精确区间时，使用[训练事件记录](recording.md)。

## 本地检查

在项目根目录执行 `python3 -I -B tests/observation.py`。测试使用构造的参数和日志字节，不读取真实进程或训练日志。
