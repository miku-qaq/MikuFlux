# 模块与扩展

## 运行边界

桌面层使用 Swift、AppKit、WKWebView、SQLite3 和系统 OpenSSH。开发机具备 Xcode 而未安装 Rust。使用原生外壳可直接处理菜单栏、系统通知、文件对话框和窗口生命周期，也避免额外引入 Rust 工具链。三维场景使用原生 Three.js，React 负责外部控件。渲染循环直接更新材质 uniform，采样和场景帧分开调度。当前构建只面向 macOS。

```text
本机 SSH 配置 → Collector.swift → 每台主机一个 OpenSSH 子进程
                                       ↓ 固定探针经 stdin 发送
                          远端 Python 3，设备工具和 /proc
                                       ↓ MF1 行帧
                           ProbeWire 校验与本机时间戳
                               ↙                 ↘
                  Store.swift / SQLite        WKWebView 桥接
                               ↘                 ↓
                       分批回读 → useSources.ts ← demo.ts（独立内存）
                                        ↓
                         样本序列和统一回放时间指针
                         ↙         ↓          ↘
                   三维与检查器   时间线    GPU 图表与进程
```

桌面入口 [main.swift](../native/main.swift) 使用私有 URL scheme 从应用包读取构建后的资源，只允许主框架访问本地首页。前端不能传入任意命令。原生消息用结构化参数发送，接口见 [desktop.ts](../src/desktop.ts)。通用设置保存在 WebKit 本地存储中。默认关闭窗口会退出，打开后台选项后关窗隐藏。进程退出时关闭 SSH 会话并结束 SQLite 队列。

[ConnectionMemory.swift](../native/ConnectionMemory.swift) 使用 UserDefaults 保存启动重连开关与已成功采样的服务器别名。重连名单与有效配置取交集。手动断开会移除别名，修改采样间隔与正常退出保留名单。用户在设置中移除仍在线的主机后，同一会话的后续采样不会把它加回来。QA 构建不启用此存储。

首次收到别名时，[connectionQueue.ts](../src/connectionQueue.ts) 和 [useSources.ts](../src/useSources.ts) 优先处理已明确开启的自动重连，启动后停留在总览。刷新配置不会再触发启动逻辑。批量请求最多同时等待 3 台主机的首次握手和首帧。收到首帧或连接失败时释放名额。网络退避仍由 Collector 管理，首次成功前的重试可以随批次取消。取消操作不影响已成功连接的主机或单独发起的会话。

若无需自动重连，应用才请求最近样本时间。Store 按仍有效的 SSH 别名和保留窗口查找最近样本，以该时间为历史查询终点。应用自动回放最近片段，结束后停在最后一帧。任务模式只回放最后一个选中进程连续存在的区间，间隔超过两倍采样周期时截断。短暂缺测时仅保留视角并隐藏读数。切换页面、选择其他服务器或主动连接后，迟到的启动响应不能覆盖用户选择。浏览器开发版缺少原生桥接，使用独立模拟源。

## 外观

- 原生窗口从 UserDefaults 的 `MikuFluxAppearance` 读取 `system`、`light` 或 `dark`。默认值为 `system`。应用观察 `NSApp.effectiveAppearance`，固定外观仅覆盖窗口及相关界面，所以改回跟随系统时能获得当前系统外观。菜单栏图标沿用系统模板图。
- [statusMenu.ts](../src/statusMenu.ts) 仅从实时主机列表提取菜单摘要。按可测卡求平均值，缺失进程表时不显示集群空闲数。只把当前主机、已连接和有连接状态的主机交给原生层，最多 64 行，合计按所有在线主机计算。任务摘要复用 `jobsAt` 的排序和 `verifiedProgress` 的日志校验，不发送命令、用户名、设备 UUID、原始日志和错误详情。
- [StatusMenu.swift](../native/StatusMenu.swift) 复用同一个状态项与浮层，展开时才刷新 [SwiftUI 面板](../native/StatusPanel.swift)。菜单栏显示选项保存在 `MikuFluxMenuDisplay`。由 [ApplicationMenus.swift](../native/ApplicationMenus.swift) 管理应用命令和页面勾选。带主机名的跳转由界面再次检查在线状态，清除旧的历史游标并进入实时孪生，不发起 SSH 连接。
- 原生容器用 WKUserScript 在文档解析之前注入选择和系统外观。[appearance.js](../public/appearance.js) 在样式和 React 之前写入根元素的 `data-appearance` 和 `data-theme`。浏览器开发版从已有 `mf-preferences` 读取选择，用媒体查询识别系统外观。
- [theme.ts](../src/theme.ts) 订阅外观变化。只有用户偏好变化或页面初始化时发出 `appearance` 消息，系统外观变化单独更新实际颜色。[style.css](../src/style.css) 提供面板、文字和曲线色值。三维场景、ECharts 和 Trace 画布按当前外观重绘，不重建数据源或切换监控页面。
- `npm run qa` 使用独立的 `app.mikuflux.qa` 偏好域和 `MikuFluxQA/samples.sqlite`，只在验收进程内模拟 macOS 外观变化。最后一个独立验收进程通过 [jobDesktop.swift](../tests/jobDesktop.swift) 接收构造的本地历史，跳过数据库和真实连接，检查 WebKit 合成画面。正式应用不包含验收入口。

## 采集和持久化

- [Collector.swift](../native/Collector.swift) 管理连接、白名单、超时和错误分类。硬件采集与事件订阅共用 `SSHFailure`，首次收到有效响应后清空启动警告。认证失败时只传递固定消息和分类码，[connectionHelp.ts](../src/connectionHelp.ts) 提供中英文提示。[probe.py](../native/probe.py) 包含 DeviceProvider、NvidiaProvider、AscendProvider 和低频 SystemProvider。扩展新设备时先保存去标识化样例，写解析测试，给实际有数据的指标赋值，再更新 Swift 字段校验与 [types.ts](../src/types.ts)。能力由有效字段、设备类型、来源和探针说明体现，未提供动态能力注册 API。
- [Store.swift](../native/Store.swift) 按主机和本地时间建复合主键，主机切换后不混合旧请求。按主键游标分页，每页最多 512 条，正文预算 640 KiB，单条超限时单独返回。每页释放 SQL 查询，等待 WebKit 收妥后再读取下一页。切换请求或读取失败时丢弃未收齐的页。前端仍缓存选中区间的完整样本，其他主机在切换后仅保留最近 15 分钟的实时缓冲。保留上限以 SQLite 活跃数据页计算，每隔约 15 秒在写入时或设置变化时清理。WAL 和待回收的空闲页会让磁盘占用暂时超过上限。数据库不加密，依赖本机账户和文件权限。
- [useSources.ts](../src/useSources.ts) 维护模拟与真实两份状态。模拟数据按时钟与场景生成，只有真实连接的有效样本进入 [alerts.ts](../src/alerts.ts)。告警记录限本次会话最近 300 条。改变采样间隔或进程识别设置会重建硬件采集连接，采样可能产生空档。连续性检查会排除时间倒退、采样间隔过长和设备标识变更。单卡消失只清除该卡的持续计时，设备清单有变动时不推断进程离开。
- 历史视窗内存随设备、进程数和时长增长。大范围查看时优先减小窗口。图表绘制前按时间桶保留极值，导出仍取原始样本。详细时间线选择最近 1 分钟至 24 小时。[本地记录](../src/views/RecordingLibrary.tsx)可在当前保留范围内按主机和截止日期查找较早的片段。

### 本地记录的分段与回放

- 记录列表通过桌面消息 `recordings` 按 SSH 别名和本地截止日期查询。原生端先检查现有别名与保留时间，在 SQLite 中只读时间戳，按倒序每页最多 32 段。下一页的截止值为上一页最早时间减一毫秒。保留策略清理后，列表里的旧片段可能已不可用。
- 相邻帧相隔超过 30 秒、距片段末帧达到 15 分钟或已收集 900 帧时开始新片段。回放仍按采样有效期显示缺口。该规则只组织本机采样，不推断模型开始训练或进程退出。
- 选中后按首尾时间读取详细采样。请求编号、当前片段和主机必须同时匹配才能接收。已选片段独立存放，后台新采样仅进入实时序列，不延长、替换或裁剪回放。片段末尾固定暂停。回到实时时清空片段并重新选择任务。顶栏暂停只暂停片段，即使此时也有实时采样。总览和告警的时间、状态取当前连接。进入总览时暂停后台回放，选择在线主机将打开它的实时画面。
- 进程列表直接传递由当前帧解析出的任务键。回放时按二分查找截取截至游标的历史，同一采样范围复用已有结果。

### 进程观测

硬件采样中的 `processes[].observation` 是可选字段。它和训练事件订阅分开工作，无需训练代码接入记录器。远端读取边界见[采集与隐私](collection.md#任务孪生与隐私边界)，可识别的字段和示例见[观测格式](observation-format.md)。

1. [Panels.tsx](../src/Panels.tsx) 中的 `jobHints` 默认开启。[useSources.ts](../src/useSources.ts) 把开关随 `connect` 发给桌面端。[Collector.swift](../native/Collector.swift) 为每个会话保存开关，关闭时在探针前写入固定的 `MF_JOB_HINTS = False`，跳过启动参数与输出文件检查。切换设置不清除已有历史，也不影响独立的事件订阅。
2. [build.sh](../scripts/build.sh) 将纯解析函数 [observation.py](../native/observation.py)、驱动适配器 [nvml_driver.py](../native/nvml_driver.py) 与 [probe.py](../native/probe.py) 拼成单个脚本。其中的 `Observations` 仅处理设备工具返回的进程。`started` 取 Linux 进程启动时的时钟滴答数，用于区分复用的 PID。`scope` 标记本账号、其他账号或归属未知。进程 CPU 根据连续采样计算，跨卡只计一份。进程活动按卡号、PID、启动时刻、设备标识及 UID 核对。优先使用 NVML，未取得该设备的可匹配样本时使用异步 pmon。只有连续两次出现的进程身份才能接收本次 NVML 活动数据。
3. 本账号的参数与日志检查在后台轮询，间隔至少 5 秒，每批最多 8 个进程。读取前后复核同一进程和 UID，按已打开的文件描述符校验并定位读取日志尾部。日志与参数检查、pmon 查询各自最多同时执行一个任务。整批参数与日志识别耗时达到 250 ms 时丢弃结果。缓存只对仍可见的同一进程生效，最长 15 秒。这个期限约束探针的读取结果，日志文件本身可能更旧。原始参数、日志行和文件路径不会进入观测字段。
4. 在 `MF1` 帧中，序列化内容超过 1,000,000 字符时先去掉训练步序列和日志事件序列，再去掉观测，仍超限时将进程表置为未知。`ProbeWire` 接收时及 [Store.swift](../native/Store.swift) 落盘前均调用 [JobObservation.clean](../native/Observation.swift) 校验固定类别、数值和时间。接收端只在本账号且开关开启时接纳模型与日志字段。SQLite 可保留筛选后的配置、步号、损失和活动读数，单独的实时可执行路径 `command` 在入库前清空。[desktop.ts](../src/desktop.ts) 的 `exportSamples` 在生成 JSON 或 CSV 前同时清空 `command` 并移除整个 `observation`。
5. [任务分组](job-groups.md)只在界面层使用明确的作业摘要和 Rank 信息。历史、暂停和缺测时不合并其他主机的实时数据。阶段、层组和专家派发来自标准输出或标准错误中符合条件的最近记录。每个进程与卡号保留独立的历史轨迹。
6. `log_snapshot` 在远端内存中按进程身份和输出文件描述符记录读取位置。一次扫描同时收集按步去重的 `series` 和按行保序的 `events`。两者共享连接基线、Rank 核对和重启边界，分别最多 32 项。[JobLogPlayer.tsx](../src/views/JobLogPlayer.tsx) 的游标只在当前任务与当前日志批次有效。[StepHistory.tsx](../src/views/StepHistory.tsx) 仅展示当前样本的序列，横轴为步号。硬件回看与步速估算仍只使用采样中的最近进度，避免为同一批日志虚构单步时刻。

## 界面和渲染

- [logicalPlan.ts](../src/twin/logicalPlan.ts) 合并同一帧中的设备、进程和任务，分别构造 PCI 树与卡间关系。发现重复设备索引或 PID 映射时，跳过有歧义的关联。[logicalLayout.ts](../src/twin/logicalLayout.ts) 分配槽位、排列和压缩桥节点。[logicalModel.ts](../src/twin/logicalModel.ts) 维护设备、总线与可单独替换的关系图层。[logicHud.ts](../src/twin/logicHud.ts) 投影标签并避开控件，[LogicInspector.tsx](../src/twin/LogicInspector.tsx) 列出所选设备的进程和可供跳转的任务。
- [hardware.ts](../src/twin/hardware.ts) 校验 PCI 地址和上游链，拒绝重复设备、回环或相互冲突的总线边。集群和整机使用同一设备顺序，保留原始采样数组与设备索引。[fabric.ts](../src/twin/fabric.ts) 以根总线及桥的完整地址合并公共路径，[HardwareTree.tsx](../src/twin/HardwareTree.tsx) 列出上游节点和亲和性来源。
- [camera.ts](../src/twin/camera.ts) 根据当前视角把三维场景的外边界投影到相机深度轴，动态调整近、远裁剪面。计算范围包含最外侧接触阴影和机架顶部。近距离放大时还会考虑镜头到模型顶部的高度。[transit.ts](../src/twin/transit.ts) 在转换坐标后为退出画面的场景单独计算裁剪面，避免把整机的深度范围套用到集群。改变板面间距或相机参数时，运行 `node src/twin/validate.mjs` 检查遮挡和切换。
- [main.tsx](../src/main.tsx) 负责界面路由、当前主机、选择、回放和窗口状态。[Sidebar.tsx](../src/Sidebar.tsx)、[SceneTools.tsx](../src/SceneTools.tsx)、[Panels.tsx](../src/Panels.tsx) 分担导航、相机控件、总览、告警和设置。
- [model.ts](../src/model.ts) 维护按时间排序的样本、定位与单位换算。历史时刻取不晚于指针且在有效期内的最后一帧，超过 1.5 个采样间隔按缺失处理。暂停时左栏和菜单栏仍体现实时主机状态。主场景、检查器和主图使用同一个回放样本。`torchDevice` 用实测进程表里的 PyTorch 线程标记和设备映射决定初始选卡及负载摘要的聚焦入口。只有映射到唯一在场设备时才推荐该卡。
- [jobs.ts](../src/views/jobs.ts) 用主机、PID、启动时刻和设备标识确定一条任务记录，排除重复映射，不将多个进程推断为同一分布式作业。单机自动视图优先选择有训练进度、模型配置或线程标记的进程，选定后按任务键跟随。该进程在回放时刻缺失时，[JobTwin.tsx](../src/views/JobTwin.tsx) 提示切换或回到之前的时间。最近 60 秒的趋势按采样时间定位，重复的进程活动时间和相同步号的损失不重复绘点。
- [JobScene.tsx](../src/twin/JobScene.tsx) 分开展示下方整卡负载和上方进程活动。[jobLayers.ts](../src/twin/jobLayers.ts) 根据显式层数最多绘制 16 张示意薄片，层数未知时显示进程阵列和 [60 秒进程历史](../src/twin/JobHistory.tsx)。上方阵列由该进程的 NVIDIA SM 活动驱动，零值或缺测时静止。只有日志明示层号才标记该条记录所在的层组。`layerTrail` 在已核对的本批日志中按当前步收集游标及之前的明确层号，分别记录前向和反向，供三维薄片与层组表共用。无法据此确定采样瞬间的活跃层。
- [Timeline.tsx](../src/Timeline.tsx) 和 [waveform.ts](../src/waveform.ts) 处理指针、播放速度、导出和折线。不同设备或不同计数器不跨边界连线。[Inspector.tsx](../src/Inspector.tsx) 根据集群、主机、设备、链路呈现数据。[pulse.ts](../src/views/pulse.ts) 以该帧为终点读取 60 秒同卡采样，[LoadPulse.tsx](../src/views/LoadPulse.tsx) 通过 `onSeek` 把采样或峰值的原始毫秒时间戳送回主时间线。
- [twin/](../src/twin/) 内的 engine 管理 WebGL 生命周期，model 组织设备、链路与拾取。[peers.ts](../src/twin/peers.ts) 读取实测样本中选中卡的有效设备对，[PeerTopology.tsx](../src/twin/PeerTopology.tsx) 按 PHB 等逻辑关系分组。只有 NVLink 端点及其方向速率已知时才能绘制对应方向的跨卡活动。修改着色器时检查低亮、缺测、满载、聚焦和后台恢复，运行资源回归测试。
- [views/](../src/views/) 包含按需加载的监控、进程和离线追踪。离线事件不进入 SSH 状态和采样数据库。添加 Trace 格式时将原始事件转换为已有 Span 结构，保留时间基准、设备、rank、stream 和原始名称，详见[分析说明](analysis.md)。

## 本机训练与多文件分析

[Training.swift](../native/Training.swift) 实现固定规模的字符预测训练。点击后 `trainLocal` 消息触发一次异步计算，界面按请求编号接收结果。没有远程执行或任意脚本入口。修改算子或求导实现后运行 `bash tests/training.sh`，核对逐参数中心差分、训练损失和显式事件边界。

[TraceWorkspace.tsx](../src/views/TraceWorkspace.tsx) 管理文件批次及当前视图，通过 [traceWorker.ts](../src/views/traceWorker.ts) 解析数据。每份文件独立保存有效事件与时间原点。训练、导入共享 [traceParser.ts](../src/views/traceParser.ts) 和 [traceGroups.ts](../src/twin/traceGroups.ts)。离开页面会释放 WebGL 上下文，当前记录保留在内存中，直到移除或替换。

[traceParser.ts](../src/views/traceParser.ts) 按扩展名读取 JSON、JSONL 和 Perfetto，支持外层 gzip。JSONL 只接收逐行 X 事件。可选的[单卡训练示例](cuda-example.md)向标准输出写这种事件，独立于应用和远程订阅。[traceClock.ts](../src/views/traceClock.ts) 把当前筛选后的区间裁剪到选区后求并集。「跳过空白」只修改播放经过时间与原始时间指针的换算，保留原始事件统计和硬件匹配时间。

## 远程训练和硬件定位

[TraceStream.swift](../native/TraceStream.swift) 为用户选择的别名单独开一个只读会话。固定的 [Python 读取器](../native/trace_stream.py) 轮询 JSONL，按节点和字段过滤。原生层再校验长度、速率、时间和字段，通过 `traceStream` 发送给 [RemoteTraining.tsx](../src/views/RemoteTraining.tsx)。订阅没有写入 SQLite 的路径。可选的训练端 [Recorder](../scripts/mikuflux_events.py) 由用户在自己的训练环境中调用。应用的保存按钮只复制随包提供的文件。

[liveTrace.ts](../src/views/liveTrace.ts) 根据主机和请求编号过滤过期消息，按写入顺序保留 4,096 条，从中选择一次运行再按事件时间分析。冻结时保存当前运行的事件和当时已载入的硬件样本。事件回放和实时跟随共用模型标注、路由、并行调度与损失组件。点击事件查看实际记录，点击主机采样定位到硬件历史。硬件匹配使用该主机的原始远端毫秒时间，排除模拟、时钟倒退、重复、未来及超过一个采样周期的记录。从事件自动定位单卡需要完整且唯一匹配的 NVIDIA GPU UUID。详见[录制说明](recording.md)。

[CorrelatedScene.tsx](../src/views/CorrelatedScene.tsx) 同时用于订阅跟随、冻结分析和离线联合回放。「硬件孪生」按时间查询设备帧，使用已有的 Twin 渲染整机。右侧只按事件起止时间显示当前区间。手动选卡可以覆盖事件匹配，点「跟随事件」恢复。「算子分组」使用独立的 TraceScene。

[traceHardware.ts](../src/views/traceHardware.ts) 从当前任务起止时间内的同机样本及起点之前仍有效的最近一帧构造硬件附件。导出只保留允许的设备、拓扑与计时字段，保留完整 UUID。时间异常或数据超限时不提供联合导出，普通事件导出仍可用。读回时严格校验版本、键名、时间顺序和容量。离线样本仅在文件会话内使用，统一标为 `recording`，不提供 SSH 定位回调，也不写入采样库。详见[联合记录格式](trace-hardware.md)。

[perfetto.ts](../src/views/perfetto.ts) 由离线导入的 Worker 调用，先按文件大小和解压预算进行限制，再筛选可配对的 TrackEvent。每个文件独立分析。支持的轨道、驻留字符串和时钟见[二进制导入说明](perfetto.md)。

## 建议的后续工作

1. 在用户选定的真实主机核对每卡 UUID、PCIe 单位、NVLink 拓扑和总量，记录驱动与设备版本、实际采样间隔以及采集开销。分别验证直连、交换网络、老驱动、MIG 和昇腾。
2. 进一步减少长范围内存，评估后台导出、多机 24 小时连续负载、系统休眠恢复和多屏分辨率切换。
3. 用生产记录验证并扩展 Perfetto 时钟支持，为跨机时钟对齐和显式的 NCCL / CUPTI / DCGM 事件建立独立适配器。主动采集能力需要单独设计授权、开销和退出清理。
4. 用真实 Developer ID 身份和公证配置验证[正式打包](distribution.md)，评估最低系统版本和不同 Mac 上的渲染质量。
