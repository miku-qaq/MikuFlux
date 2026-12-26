import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { TwinProps } from '../types'
import { engine } from './engine'
import { studio } from './palette'
import PeerTopology from './PeerTopology'

export function Twin(props: TwinProps) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<ReturnType<typeof engine> | null>(null)
  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(false)
  const preview = useCallback((id: number | null) => view.current?.preview(id), [])
  useLayoutEffect(() => {
    const fail = (err: unknown) => {
      console.error('Digital Twin rendering failed', err)
      setFailed(true)
    }
    try {
      view.current = engine(host.current!, props, fail, () => setReady(true))
    } catch (e) {
      fail(e)
    }
    return () => {
      view.current?.dispose()
      view.current = null
    }
  }, [])
  useLayoutEffect(() => {
    view.current?.sync(props)
  })
  return (
    <div
      ref={host}
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        background: studio[props.theme].backdrop,
        color: studio[props.theme].label.text,
      }}
    >
      {ready && !failed && !props.cluster && props.selected != null && (
        <PeerTopology
          {...props}
          key={JSON.stringify([props.sample?.host, props.selected, props.focused])}
          preview={preview}
        />
      )}
      {!failed && !ready && (
        <div className="preparing" role="status">
          <img src="./logo.svg" width="30" height="30" alt="" />
          {props.lang === 'zh' ? '正在加载三维场景…' : 'Loading 3D scene…'}
        </div>
      )}
      {failed && (
        <div
          role="alert"
          style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', fontSize: 13 }}
        >
          {props.lang === 'zh'
            ? '三维场景无法加载，请检查 WebGL 2 或使用 GPU 监控'
            : '3D unavailable. Check WebGL 2 or open GPU Monitor.'}
        </div>
      )}
    </div>
  )
}
export default Twin
