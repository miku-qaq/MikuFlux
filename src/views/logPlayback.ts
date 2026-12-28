import type { LogEntry } from './jobLog.ts'

export interface StepRange {
  step: number
  first: number
  last: number
}

// logEntries already verified non-decreasing steps. Indices stay relative
// to that exact batch so layer trails, routes and repeated events line up.
export function stepRanges(entries: LogEntry[]) {
  const ranges: StepRange[] = []
  entries.forEach(({ step }, i) => {
    const tail = ranges.at(-1)
    if (tail?.step === step) tail.last = i
    else ranges.push({ step, first: i, last: i })
  })
  return ranges
}

export interface LogCursor {
  batch: string
  i: number
  playing: boolean
  // A paused single-step playback keeps its own stop, even on resume.
  through?: number
}

export function startStep(batch: string, range: StepRange): LogCursor {
  const { first, last } = range
  return first === last
    ? { batch, i: first, playing: false }
    : { batch, i: first, playing: true, through: last }
}

export function advanceLog(cursor: LogCursor, last: number): LogCursor {
  if (!cursor.playing) return cursor
  const end = cursor.through ?? last
  const i = Math.min(end, cursor.i + 1)
  return i === end ? { batch: cursor.batch, i, playing: false } : { ...cursor, i }
}
