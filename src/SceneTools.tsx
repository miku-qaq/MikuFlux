import {
  Box,
  Focus,
  Rotate3D,
  RotateCcw,
  Square,
  Shapes,
  Plus,
  Minus,
  CircleHelp,
  Waypoints,
  GitFork,
} from 'lucide-react'
import { scenarios, type Scenario } from './demo'
import { Icon, Select } from './ui'
import Workload from './Workload'
import type { Lang, CameraAction, Sample } from './types'
import type { Hardware } from './twin/hardware'
type Props = {
  routes?: Hardware
  fabric: boolean
  toggleFabric: () => void
  lang: Lang
  scenario: Scenario
  setScenario: (v: Scenario) => void
  demo: boolean
  sample?: Sample
  projection: string
  orbit: boolean
  ortho: boolean
  setOrbit: (v: boolean) => void
  setOrtho: (v: boolean) => void
  reduced: boolean
  selected: number | null
  focused: boolean
  cluster: boolean
  canView: boolean
  fps: number
  angle: (v: CameraAction) => void
  select: (id: number | null, focus: boolean) => void
  inspect: () => void
  showTrace: () => void
  showJob?: () => void
  hint: boolean
  help: (v: boolean) => void
}
export default function SceneTools({
  routes,
  fabric,
  toggleFabric,
  lang,
  scenario,
  demo,
  sample,
  projection,
  orbit,
  ortho,
  setOrbit,
  setOrtho,
  focused,
  selected,
  cluster,
  angle,
  select,
  canView,
  fps,
  hint,
  help,
  setScenario,
  inspect,
  showTrace,
  showJob,
  reduced,
}: Props) {
  const z = lang === 'zh'
  const scenarioPicker = (
    <Select
      cls="scenario"
      label={z ? '演示场景' : 'Scenario'}
      items={Object.entries(scenarios).map(([k, v]) => [k, v[z ? 0 : 1]])}
      value={scenario}
      onChange={(v) => {
        setScenario(v as Scenario)
      }}
    >
      <Waypoints size={15} />
    </Select>
  )

  return (
    <>
      <div className="controls">
        {demo ? (
          scenarioPicker
        ) : sample?.gpus.length ? (
          <Workload
            sample={sample}
            lang={lang}
            inspect={inspect}
            trace={showTrace}
            showJob={showJob}
            focus={(idx) => select(idx, true)}
          />
        ) : (
          <span className="source-tag">{sample?.source ?? 'OpenSSH'}</span>
        )}
        <div className="spacer" />
        {canView && (
          <div className="tools">
            <Select
              label={z ? '相机视角' : 'Camera view'}
              value={projection}
              items={[
                ['isometric', z ? '等轴测' : 'Isometric'],
                ['top', z ? '俯视' : 'Top'],
                ['front', z ? '正视' : 'Front'],
              ]}
              onChange={(v) => angle(v as CameraAction)}
            >
              <Box size={15} />
            </Select>
            <i />
            <Icon
              icon={ortho ? Square : Shapes}
              label={z ? '正交 / 透视' : 'Orthographic / Perspective'}
              active={ortho}
              onClick={() => setOrtho(!ortho)}
            />
            <Icon
              icon={Rotate3D}
              label={z ? '自动旋转' : 'Auto orbit'}
              active={orbit}
              onClick={() => setOrbit(!orbit)}
              disabled={reduced}
            />
            <Icon
              icon={Focus}
              label={z ? '聚焦选中设备' : 'Focus device'}
              disabled={selected == null || cluster}
              active={focused}
              onClick={() => (focused ? angle('reset') : select(selected, true))}
            />
            <i />
            <Icon icon={RotateCcw} label={z ? '复位视角' : 'Reset camera'} onClick={() => angle('reset')} />
          </div>
        )}
      </div>
      {!!routes?.roots.size && !focused && (
        <button
          className="mf-fabric-button"
          type="button"
          aria-pressed={fabric}
          onClick={toggleFabric}
          title={
            z
              ? '切换系统报告的 PCIe 路径，位置为示意'
              : 'Toggle OS-reported PCIe paths with schematic placement'
          }
        >
          <GitFork size={13} />
          {z ? 'PCIe 结构' : 'PCIe paths'}
          <small>
            {fabric
              ? z
                ? '返回负载'
                : 'Back to activity'
              : (routes.nodes.size ? 'NUMA × ' + routes.nodes.size + ' · ' : '') +
                (z ? '根总线 ' : 'Roots ') +
                routes.roots.size}
          </small>
        </button>
      )}
      {demo && sample && <div className="phase">{sample.phase}</div>}
      {canView && (
        <div className="zoom">
          <Icon icon={Plus} label={z ? '放大' : 'Zoom in'} onClick={() => angle('in')} />
          <Icon icon={Minus} label={z ? '缩小' : 'Zoom out'} onClick={() => angle('out')} />
        </div>
      )}
      <div className={'legend' + (fabric ? ' mf-fabric-legend' : '')}>
        {fabric ? (
          <>
            <span>
              <i />
              {z ? '根总线' : 'Root bus'}
            </span>
            <span>
              <i />
              {z ? '上游桥' : 'Bridge'}
            </span>
            <span>
              <i />
              {z ? 'PCIe 路径' : 'PCIe path'}
            </span>
          </>
        ) : (
          <>
            <span>
              <i />
              {z ? '计算' : 'Compute'}
            </span>
            <span>
              <i />
              {z ? '显存' : 'Memory'}
            </span>
            <span>
              <i />
              PCIe
            </span>
            <span>
              <i />
              NVLink
            </span>
            <span>
              <i />
              {z ? '网络' : 'Network'}
            </span>
          </>
        )}
        <Icon
          icon={CircleHelp}
          label={z ? '数据说明' : 'Data semantics'}
          onClick={() => help(!hint)}
          size={14}
        />
        <div className="spacer" />
        {!demo && sample && <small className="source-inline">{sample.source}</small>}
        <small>
          {fabric
            ? z
              ? '连接关系 · 不表示流量'
              : 'Paths · no rates'
            : routes?.measured
              ? z
                ? '拓扑实测 · 卡位示意'
                : 'Reported topology · schematic'
              : z
                ? '逻辑拓扑'
                : 'Logical topology'}
        </small>
        <small className="fps">{fps ? fps + ' FPS' : ''}</small>
      </div>
      {hint && (
        <div className="guide" onClick={() => help(false)}>
          <b>{z ? '图例与数据来源' : 'Legend & sources'}</b>
          {routes?.measured && (
            <p>
              {z
                ? '设备按 NUMA 亲和性与上游 PCI 桥排序。N 表示 NUMA，后面是总线地址。切换 PCIe 结构后，亮线标示选中卡的访问路径。槽位、距离和 CPU 图标仅示意，不能推断服务器实体布局。'
                : 'Ordered by NUMA affinity and PCI ancestry. N is the NUMA node. The PCIe layer highlights selected paths. Slots, distances and the CPU symbol are illustrative.'}
            </p>
          )}
          <p>
            {z
              ? '利用率映射到芯片亮度，显存容量映射到蓝色填充。实际计算位置未知。'
              : 'Utilization drives die activity. Blue fill shows allocated memory, not bandwidth.'}
          </p>
          <p>{z ? '满亮参考值（GB/s）' : 'Brightness reference (GB/s)'} · PCIe 32 · NVLink 100 · NIC 12.5</p>
          <p>
            {z
              ? '演示为模拟值。实测卡间流量仅来自确认的链路。曲线中青绿为利用率，紫色为发送速率（优先 NVLink）。'
              : 'DEMO is simulated. Measured peer activity requires mapped counters. Curves show utilization and TX (NVLink preferred).'}
          </p>
          {!demo && (
            <p>
              {z
                ? '训练负载的三条色带依次显示计算、显存读写活动和 PCIe 收发总量。训练阶段请查看算子追踪。'
                : 'Activity bands show compute, memory activity and PCIe RX + TX. Use a trace for phases.'}
            </p>
          )}
          <p>
            {z
              ? '拖动旋转，右键平移，滚轮缩放。双击聚焦，点空白查看主机。'
              : 'Drag to orbit, right-drag to pan, scroll to zoom. Double click to focus. Clear selection for host stats.'}
          </p>
        </div>
      )}
    </>
  )
}
