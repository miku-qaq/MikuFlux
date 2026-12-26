import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronUp, Layers, PanelRightOpen } from 'lucide-react'
import type { TwinProps } from '../types'
import { groupPeers, peerRelations, pathName } from './peers'
import './peerTopology.css'

type Props = Pick<TwinProps, 'sample' | 'selected' | 'focused' | 'lang' | 'onLink' | 'onSelect'> & {
  preview: (id: number | null) => void
}

export default function PeerTopology({ sample, selected, focused, lang, preview, onSelect, onLink }: Props) {
  const peers = useMemo(() => peerRelations(sample, selected), [sample, selected])
  const groups = useMemo(() => groupPeers(peers), [peers])
  const [open, toggle] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useId()
  const z = lang === 'zh'
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) toggle(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      toggle(false)
      button.current?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape, true)
      preview(null)
    }
  }, [open, preview])
  useEffect(() => {
    if (!peers.size) toggle(false)
  }, [peers])
  if (!peers.size) return null
  const first = groups[0]
  const common = groups.length === 1
  const summary = common
    ? first.kind + ' · ' + pathName(first.kind, z)
    : groups
        .slice(0, 3)
        .map((g) => g.kind)
        .join(' · ') + (groups.length > 3 ? ' …' : '')
  const title = 'GPU ' + selected + (z ? ' 拓扑' : ' topology')
  const targets =
    common && peers.size <= 3
      ? first.devices.map(({ id }) => '#' + id).join(' ')
      : peers.size + (z ? ' 对端' : peers.size === 1 ? ' peer' : ' peers')
  const help = z
    ? '显示已报告的逻辑关系，不表示实际布线或传输速率。'
    : 'Reported connectivity only. Physical routes and rates are separate.'
  return (
    <div ref={root} className="mf-peers">
      <button
        ref={button}
        className="mf-peer-summary"
        type="button"
        title={help}
        aria-label={[title, summary, targets].join(' · ')}
        aria-expanded={open}
        aria-controls={open ? list : undefined}
        onClick={() => toggle(!open)}
      >
        <Layers size={14} />
        <b>{z ? title : 'GPU ' + selected}</b>
        <span>{summary}</span>
        <small>{targets}</small>
        <ChevronUp size={14} />
      </button>
      {open && (
        <div className="mf-peer-menu" id={list} role="group" aria-label={title}>
          <p>{help}</p>
          <div className="mf-peer-rows">
            {groups.map(({ kind, devices }) => (
              <div key={kind} className="mf-peer-row" data-solo={devices.length === 1}>
                <strong>{kind}</strong>
                <span>{pathName(kind, z)}</span>
                <div className="mf-peer-targets">
                  {devices.map(({ id, link }) => (
                    <div
                      key={id}
                      onPointerEnter={() => preview(id)}
                      onPointerLeave={() => preview(null)}
                      onFocus={() => preview(id)}
                      onBlur={() => preview(null)}
                    >
                      <button
                        type="button"
                        title={(z ? '定位 GPU ' : 'Locate GPU ') + id}
                        onClick={() => onSelect(id, focused)}
                      >
                        GPU {id}
                      </button>
                      <button
                        type="button"
                        title={
                          (z ? '检查拓扑关系 ' : 'Inspect connectivity ') + 'GPU ' + selected + ' · GPU ' + id
                        }
                        aria-label={
                          (z ? '检查拓扑关系 ' : 'Inspect connectivity ') + 'GPU ' + selected + ' · GPU ' + id
                        }
                        onClick={() => onLink(link)}
                      >
                        <PanelRightOpen size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
