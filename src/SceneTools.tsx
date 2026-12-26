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
} from 'lucide-react'
import { scenarios, type Scenario } from './demo'
import { Icon, Select } from './ui'
import Workload from './Workload'
import type { Lang, CameraAction, Sample } from './types'
type Props = {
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
      {demo && sample && <div className="phase">{sample.phase}</div>}
      {canView && (
        <div className="zoom">
          <Icon icon={Plus} label={z ? '放大' : 'Zoom in'} onClick={() => angle('in')} />
          <Icon icon={Minus} label={z ? '缩小' : 'Zoom out'} onClick={() => angle('out')} />
        </div>
      )}
      <div className="legend">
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
        <Icon
          icon={CircleHelp}
          label={z ? '数据说明' : 'Data semantics'}
          onClick={() => help(!hint)}
          size={14}
        />
        <div className="spacer" />
        {!demo && sample && <small className="source-inline">{sample.source}</small>}
        <small>{z ? '逻辑拓扑' : 'Logical topology'}</small>
        <small className="fps">{fps ? fps + ' FPS' : ''}</small>
      </div>
      {hint && (
        <div className="guide" onClick={() => help(false)}>
          <b>{z ? '图例与数据来源' : 'Legend & sources'}</b>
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
