import { readRecordings } from './traceImport'
self.onmessage = async (event: MessageEvent<File[]>) => {
  try {
    self.postMessage({ recordings: await readRecordings(event.data) })
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'format' })
  }
}
