import { fileLimit, readTrace } from './traceParser.ts'
import type { TraceData } from './traceParser.ts'

export interface Recording {
  name: string
  data: TraceData
}

// The budget covers the entire selected set, including decompressed bytes.
// Each file retains its own origin. Ranks never share an assumed clock.
export async function readRecordings(files: File[]): Promise<Recording[]> {
  if (files.length > 16) throw new Error('count')
  if (files.reduce((n, f) => n + f.size, 0) > fileLimit) throw new Error('large')
  let budget = fileLimit
  const next: Recording[] = []
  for (const file of files) {
    const { data, bytes } = await readTrace(file, budget)
    next.push({ name: file.name, data })
    budget -= bytes
  }
  return next
}
