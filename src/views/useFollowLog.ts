import { useLayoutEffect, useRef, useState } from 'react'
import type { useLogPlayer } from './JobLogPlayer'
import type { Job } from './jobs'
import { firstNewEntry } from './trainingReview'

type Player = ReturnType<typeof useLogPlayer>

// Show the newest group of incoming records at a readable cadence. Older
// pending highlights are dropped immediately if a new log tail arrives.
export function useFollowLog(job: Job | undefined, log: Player, live: boolean) {
  const [off, setOff] = useState<string>()
  const [running, setRunning] = useState(false)
  const enabled = !!(live && job && log && job.key !== off)
  const previous = useRef<
    { id: string; write: number; step: number; entries: NonNullable<Player>['entries'] } | undefined
  >(undefined)
  const o = job?.observation
  const id = JSON.stringify([job?.key, o?.layers, o?.runId, o?.world, o?.rank])
  const batch = log?.batch
  useLayoutEffect(() => {
    setRunning(false)
    const prev = previous.current
    const write = o?.logAt
    previous.current = undefined
    if (!log || !enabled || !write || o?.step == null) return
    previous.current = { id, write, step: o.step, entries: log.entries }
    if (prev?.id !== id || prev.write >= write || o.step < prev.step || document.hidden) return
    const from = firstNewEntry(prev.entries, log.entries)
    if (from == null || from >= log.last) return
    let i = from
    log.move(i)
    setRunning(true)
    const timer = window.setInterval(
      () => {
        if (document.hidden) i = log.last
        else i++
        log.move(i)
        if (i >= log.last) {
          window.clearInterval(timer)
          setRunning(false)
        }
      },
      Math.min(420, Math.max(100, Math.floor(2800 / (log.last - from)))),
    )
    return () => window.clearInterval(timer)
  }, [enabled, id, batch, o?.step])
  return {
    enabled,
    running,
    stop: () => setOff(job?.key),
    toggle: () => {
      setOff(enabled ? job?.key : undefined)
      log?.move(log.last)
    },
  }
}
