# Perfetto 二进制训练回放

在离线训练回放中选择 `.pftrace`、`.perfetto-trace` 或带外层 `.gz` 的同名文件。应用在本机解码，不上传轨迹，不调用外部程序。支持的是 Perfetto 二进制文件中有配对起止事件的命名区间。只记录了系统调度、计数器或瞬时标记的文件无法生成这类回放。

## 数据如何进入回放

`src/views/traceParser.ts` 的 `readTrace` 按扩展名选择二进制导入器，检查文件和解压预算。`src/views/perfetto.ts` 的 `decodePerfetto` 输出 Chrome Trace 的完整区间 `ph = X`。`parseTrace` 复用现有分类、排序和相对时间轴，文件起点是首个有效区间的开始时刻。

| 范围       | 读取规则                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 文件       | [Trace.packet](https://github.com/google/perfetto/blob/main/protos/perfetto/trace/trace.proto) 的 1 号字段按文件顺序读取，每条消息对应一个 [TracePacket](https://github.com/google/perfetto/blob/main/protos/perfetto/trace/trace_packet.proto)。                                                                                                                              |
| 区间       | [TrackEvent](https://github.com/google/perfetto/blob/main/protos/perfetto/trace/track_event/track_event.proto) 的类型字段 9 取 1、2 时分别入栈、出栈。按写入序列和轨道 UUID 分栈，要求同序列、同轨道、正确嵌套。结束包可以省略名称。                                                                                                                                           |
| 名称和类别 | 名称取事件字段 23 或 10 引用的驻留字符串。类别取字段 22 或字段 3 引用的驻留类别，支持打包和逐个编码。按序列分别维护 [InternedData](https://github.com/google/perfetto/blob/main/protos/perfetto/trace/interned_data/interned_data.proto) 的类别表 1 和名称表 2，可在同一包首次引用。                                                                                           |
| 轨道       | 先读事件的轨道 UUID 11，再读该序列先前给出的 [TrackEventDefaults](https://github.com/google/perfetto/blob/main/protos/perfetto/trace/trace_packet_defaults.proto)，两者都缺失时采用协议的全局轨道 0。                                                                                                                                                                          |
| 身份       | [TrackDescriptor](https://github.com/google/perfetto/blob/main/protos/perfetto/trace/track_event/track_descriptor.proto) 可在事件之后出现。读取明确的进程号、线程号及轨道名。无直接归属的子轨道可沿一层父轨道取得进程号。缺少线程号时用 `track:<UUID>` 区分轨道，这个键不代表操作系统线程号。转换结果的 `args.track_uuid` 保留十进制 64 位标识，`args.track_name` 保留轨道名。 |

不会从线程、轨道名、UUID 或事件名推断 Rank、设备号、通信对端、利用率、训练阶段边界或硬件连接。也不把轨道名称当成缺失的算子名称。区间仍按已有规则依据原始事件名分类。

## 时间和失效处理

- 使用包时间戳 8。时钟先取包字段 58，再取序列默认值，未指定时按协议取 BOOTTIME。支持纳秒制的内建时钟 1–6 和 11。具备 [ClockSnapshot](https://github.com/google/perfetto/blob/main/protos/perfetto/trace/clock_snapshot.proto) 声明的序列本地时钟 64–127 可指定单位乘数。增量时钟必须有快照基准，之后引用该时钟的每个带时间戳的包都推进基准，包括非区间包。
- 仅接受单机、单一可用时钟域。不同写入序列的本地时钟即使编号相同也不能合并。不做跨时钟校准。区间两端时钟不一致时跳过该区间，多个完整区间来自不同域时拒绝整份文件。
- 用 `BigInt` 解析时间戳、求差和换算单位。输出的 `ts` 与 `dur` 为微秒数，保留源时钟的时间基准。极大绝对时间转换为浮点微秒后可能损失亚微秒精度。无法区分起止的结果被跳过，超出安全整数微秒范围的时间不导入。
- 丢包标记 42 非零时放弃该序列尚未闭合的区间。需要增量状态却没有有效基准时也暂停读取该序列。收到序列标记 13 的清空位或旧字段 41 后，清空驻留表、默认值和本地时钟，再处理新状态。单纯的定期状态刷新允许此前已完整解析的开始事件正常结束。
- 无效子区间保留栈位，避免误配到外层。未配对、名称丢失或冲突、非正时长、描述符归属冲突和缺少时间基准的区间均不展示。跳过数累计无效区间、未配对的起止事件、未支持的 TrackEvent 和失效序列中丢弃的事件。该计数不等于底层丢包数。

当前没有实现跨写入序列配对、旧版事件内时间戳、LegacyEvent、Flow、DebugAnnotation、ftrace、计数器、瞬时事件及完整的系统级轨道合并。包内 DEFLATE 或 Zstandard 压缩子流可能包含影响后续解码的时序状态，因此遇到字段 50 或 133 会拒绝整份文件。外层 gzip 单独处理。

## 边界与复验

解码器按 [Protocol Buffers 二进制格式](https://protobuf.dev/programming-guides/encoding/) 读取已支持字段。长度必须落在所属消息内。变长整数最多 10 字节。未知定长字段可跳过。截断、越界、无效 UTF-8、已识别单值字段重复和不支持的线格式会报 `format`。超出以下预算报 `large`。没有可用区间或无法可靠解释的文件报 `perfetto`。

- 二进制输入上限 96 MiB，最多 100 万个包、50 万个参与解码的 TrackEvent、16,384 个序列、65,536 个轨道描述符。
- 同时待闭合的开始事件最多 65,536 个，同一序列同一轨道嵌套最多 1,024 层。
- 驻留条目累计最多 25 万个，每个已读取字符串最多 16 KiB。每个事件最多 64 个类别，类别内容合计最多 16,384 个 UTF-16 码元。事件名称和类别展开后累计最多 64 Mi 个码元。

在项目根目录执行 `node --experimental-strip-types --test tests/perfetto.test.ts`。测试包含独立手写的二进制样例、嵌套区间、64 位标识、驻留表、时钟快照、丢包与压缩边界。最小样例的十六进制为 `0a1040e8075a0b48015807ba010447454d4d0a0940ac1b5a0448025807`，预期轨道为 7，事件名为 GEMM，起点为 1 µs，时长为 2.5 µs。

开发验证使用按官方字段定义构造的二进制文件。独立 Python 编码的三步训练样例及其外层 gzip 版本均得到 21 个完整区间，0 项跳过，首个区间起点为 1,000,000 µs，时间跨度为 32 ms。该结果只覆盖合成输入，尚未用实际生产环境导出的 Perfetto 文件做兼容性验收。
