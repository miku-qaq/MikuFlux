import { Cable, ChevronRight, RotateCcw, Server, X } from 'lucide-react'
import type { Lang } from './types'
import './connections.css'

export interface ConnectionControls {
  autoReconnect: boolean
  setAutoReconnect: (on: boolean) => void
  remembered: string[]
  forget: (host: string) => void
  allCount: number
  restoreCount: number
  start: (mode: 'all' | 'restore') => void
  cancel: () => void
  pending: number
  queued: string[]
}

type Props = { connections: ConnectionControls; lang: Lang }

function StartupSwitch({ connections, lang }: Props) {
  const label = lang === 'zh' ? '启动时自动重连' : 'Reconnect on launch'
  return (
    <label className="mf-startup-switch">
      {label}
      <button
        type="button"
        role="switch"
        data-auto-reconnect
        className="toggle"
        aria-label={label}
        aria-checked={connections.autoReconnect}
        onClick={() => connections.setAutoReconnect(!connections.autoReconnect)}
      >
        <i />
      </button>
    </label>
  )
}

function memoryHint(lang: Lang, count: number) {
  if (!count)
    return lang === 'zh'
      ? '成功连接后会记住服务器。开启自动重连，下次启动时即可恢复。'
      : 'Successful connections are saved. Enable reconnect to restore them on the next launch.'
  return lang === 'zh'
    ? `已记住 ${count} 台服务器。手动断开后，该服务器将从重连列表移除。`
    : `${count} saved. Disconnect a server to remove it from the reconnect list.`
}

export function ConnectionBar({ connections, lang }: Props) {
  const z = lang === 'zh'
  const { start, cancel, allCount, remembered, restoreCount, pending, queued } = connections
  return (
    <div className="mf-connection-bar" role="group" aria-label={z ? '批量连接' : 'Batch connections'}>
      <div className="mf-connection-row">
        <div className="mf-connection-actions">
          {pending > 0 ? (
            <>
              <span data-connect-pending role="status">
                <i className="dot connecting" />
                {z
                  ? `剩余 ${pending} 台 · ${queued.length} 台排队中`
                  : `${pending} remaining · ${queued.length} queued`}
              </span>
              <button type="button" data-connect-cancel onClick={cancel}>
                <X size={14} />
                {z ? '取消批量' : 'Cancel batch'}
              </button>
            </>
          ) : (
            <>
              {remembered.length > 0 && (
                <button
                  type="button"
                  data-connect-restore
                  className="primary"
                  disabled={!restoreCount}
                  onClick={() => start('restore')}
                  title={(z ? '重连列表 · ' : 'Saved servers · ') + remembered.join(' · ')}
                >
                  <RotateCcw size={14} />
                  {z ? '恢复上次' : 'Restore last'} ({restoreCount})
                </button>
              )}
              <button
                type="button"
                data-connect-all
                className={restoreCount ? undefined : 'primary'}
                disabled={!allCount}
                onClick={() => start('all')}
                title={z ? '连接所有未连接的 SSH 服务器' : 'Connect all disconnected SSH servers'}
              >
                <Cable size={15} />
                {z ? '全部连接' : 'Connect all'} ({allCount})
              </button>
            </>
          )}
        </div>
        <StartupSwitch {...{ connections, lang }} />
      </div>
      <div className="mf-connection-note">
        {pending > 0
          ? z
            ? '取消仅停止本批次中尚未连上的服务器，已在线的服务器不受影响。'
            : 'Cancel stops only pending connections in this batch. Online servers stay connected.'
          : memoryHint(lang, remembered.length)}
      </div>
    </div>
  )
}

export function ConnectionPreferences({ connections, lang }: Props) {
  const z = lang === 'zh'
  const { remembered, forget } = connections
  return (
    <div className="mf-connection-preferences">
      <StartupSwitch {...{ connections, lang }} />
      {remembered.length > 0 ? (
        <details data-remembered>
          <summary>
            <ChevronRight size={14} />
            {z ? '管理重连列表' : 'Manage saved servers'} ({remembered.length})
          </summary>
          <div className="mf-connection-note">
            {z
              ? '移除会取消排队，已在线的服务器保持连接。手动断开也会移除该服务器。'
              : 'Removing a server cancels its queue entry and keeps active connections open. Disconnecting also removes it.'}
          </div>
          <ul>
            {remembered.map((name) => (
              <li key={name}>
                <Server size={14} />
                <span title={name}>{name}</span>
                <button
                  type="button"
                  data-forget-host={name}
                  aria-label={z ? `移除 ${name}` : `Remove ${name}`}
                  onClick={() => forget(name)}
                >
                  {z ? '移除' : 'Remove'}
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : (
        <div className="mf-connection-note">{memoryHint(lang, 0)}</div>
      )}
    </div>
  )
}
