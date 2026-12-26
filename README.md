# MikuFlux

MikuFlux 是 macOS 上的 GPU 监控工具。它把同一时刻的设备样本放在三维主板、时间线、监控图和进程表中。原始开发任务书保存在 [SPEC.md](SPEC.md)。

![MikuFlux 白色外观，四卡 MoE 演示，来自本机应用窗口](docs/screenshots/MikuFlux-release.png)

[黑色外观](docs/screenshots/desktop.png) · [外观设置](docs/screenshots/settings-light.png) · [GPU 监控](docs/screenshots/monitor-light.png)

## 直接使用

首次从 GitHub 克隆后，请按[本机开发](#本机开发)中的步骤构建应用。已有本地构建时，在 Finder 打开 `build/MikuFlux.app`，或挂载 `build/MikuFlux.dmg`，把应用拖到 Applications。此构建面向 Apple Silicon 和 macOS 14 以上，经过本地临时签名。未使用 Developer ID 签名，未公证。应用可离线启动，运行时不需要 Node、Vite 服务或 Rust。

按 **⌘ ,** 或点击左下角 **设置 → 外观**，可选 **白色、黑色、跟随系统**。首次使用默认跟随 macOS，系统外观变化时窗口会自动切换。手动选择会立即生效并在重启后保留。切换外观保留相机、选中的设备、回放位置和图表缩放。

1. 首次打开进入 **DEMO**。左上可以切换 MoE、数据并行、张量并行、流水线、高计算、显存压力、通信瓶颈、负载不均和空闲。默认四卡，点击左栏不同主机可切到八卡和昇腾演示。在设置里可把 atlas-01 改成 1、2、4、8、16 卡。
2. 拖动旋转，滚轮或触控板缩放，右键或按住 Shift 拖动平移。双击设备聚焦，单击空白查看主机资源。顶部工具切换正交、透视和相机预设。按 Esc 退出聚焦。点击“所有服务器”看集群。
3. 顶栏暂停只冻结主视图。底部曲线可拖动定位，播放键启动历史回放，点击“返回实时”追上采集。青绿线表示计算活动，紫线表示优先取 NVLink、其次取 PCIe 的发送速率，量程分别为 100、32 GB/s。缺测处不连线。详细时间线支持按窗口导出 JSON 和 CSV。
4. 用“GPU 监控”查看指标与多卡曲线。“进程”可按用户、设备、PID 和可执行路径筛选并跳回设备。打开“时间线 → 离线追踪”导入 PyTorch Profiler 或 Chrome Trace 的 JSON / JSON.GZ。导入事件与普通采样分开处理。
5. 点击左下角“连接 SSH”进入主机列表，**再点击目标别名旁的连接按钮**。只会连接明确选中的主机。可并行选择多台。返回 DEMO 会断开当前采集。首次使用请先在终端核对主机指纹、确认密钥能用于非交互登录。远端需要已有 Python 3.6+ 和兼容的设备管理工具。
6. 在“告警”调整温度、显存、空闲和 PID 规则。系统通知需主动开启。设置可切换简中 / English、渲染档位、动画、保留上限和关窗后后台监控。开启后台后从菜单栏重新显示窗口，⌘Q 完全退出。

## 数据边界

- 启动时解析本机 SSH 别名，**不会遍历登录**。采集由系统 OpenSSH 运行，使用固定只读探针。应用不安装远端依赖，不读取私钥内容或进程参数，不提供结束训练进程的动作。采集不需要 sudo。请只使用你信任的 SSH 配置。
- 演示仅在内存产生，预置约五分钟模拟样本，切换场景或采样间隔会重建演示序列。真实历史按主机别名保存在 `~/Library/Application Support/MikuFlux/samples.sqlite`，默认 24 小时、512 MiB。改小上限会删除超过限制的旧样本。采集数据及导出可能含设备 UUID、别名和用户名。
- 远端命令行列只提供允许访问的可执行路径。历史和导出省略该路径。进程告警只说明 PID 从连续可见的设备进程表消失，无法证明操作系统进程已终止。
- 设备阵列和显存布局属于示意。GPU 利用率无法推导 SM 占用率，显存分配量无法推导显存带宽。逻辑连通性不代表正在传输。只有可信端点和计数器同时可用时才画卡间活动，单卡聚合速率只在相应接口或详情中展示。不能据此断定训练阶段或集合通信算法。

## 本机开发

本次使用的工具为 Node 24.14、npm 11.11、Xcode 27.3、Swift 6.4.4、Python 3.13。命令在本项目根目录的 macOS 终端执行。

```sh
npm ci
npm run dev
```

浏览器开发版适合调试演示和界面，本地桥接、SSH、菜单栏与数据库需运行桌面版。以下命令只改动本项目构建产物，不安装应用。

```sh
npm run app
open build/MikuFlux.app
npm run dmg
```

`npm run verify` 会运行单元、采集、存储、许可、生产前端构建、界面和三维资源测试，需要本机 Google Chrome。运行 `npm run qa` 可生成独立的原生验收应用，分四次启动，验证偏好恢复、取样、截图并退出。它使用独立的偏好和数据库，读取 SSH 别名数量，不发起连接。日志和截图位于 `build/qa`、`build/browser`、`build/bridge`、`build/appearance` 和 `build/theme-views`。更新运行依赖后请运行 `node scripts/licenses.mjs` 并复核第三方声明。

## 版本管理

主分支为 `main`。标签 `v0.1.0` 对应首个受版本管理的可运行版本，包含三种外观模式。仓库包含源码、依赖锁文件、测试和演示截图。构建产物、数据库、真实采集截图与视频、实机报告 `docs/live-test.md` 仅在本机保留。

## 维护文档

- [架构与扩展](docs/architecture.md)
- [SSH、NVIDIA、昇腾与指标含义](docs/collection.md)
- [三维渲染、性能和资源释放](docs/rendering.md)
- [监控、进程与离线 Trace](docs/analysis.md)
- [验收记录、实际截图与已知限制](docs/validation.md)
- [第三方许可和资源说明](docs/THIRD_PARTY.md)
