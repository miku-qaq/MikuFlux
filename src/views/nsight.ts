// One physical line per row in an nsys stats cuda_gpu_trace CSV. Kernel
// templates can contain commas and escaped quotes. Reject malformed quoting.
function split(line: string) {
  const values: string[] = []
  let i = 0
  while (i <= line.length) {
    if (values.length >= 128) return
    if (line[i] === '"') {
      let start = ++i
      const parts: string[] = []
      for (;;) {
        const next = line.indexOf('"', start)
        if (next < 0) return
        parts.push(line.slice(start, next))
        i = next + 1
        if (line[i] !== '"') break
        parts.push('"')
        start = ++i
      }
      if (i < line.length && line[i] !== ',') return
      values.push(parts.join('').trim())
    } else {
      const end = line.indexOf(',', i)
      const value = line.slice(i, end < 0 ? line.length : end)
      if (value.includes('"')) return
      values.push(value.trim())
      if (end < 0) break
      i = end
    }
    i++
  }
  return values
}

function timeColumn(names: string[], name: string) {
  const units: Record<string, number> = { ns: 0.001, us: 1, µs: 1, μs: 1, ms: 1000, s: 1000000 }
  const found = names.flatMap((v, i) => {
    const match = /^(start|duration)\s*\((ns|us|µs|μs|ms|s)\)$/.exec(v)
    return match && match[1] === name ? [{ index: i, scale: units[match[2]] }] : []
  })
  if (found.length !== 1) throw new Error('nsight')
  const { index, scale } = found[0]
  return (row: string[]) => {
    const v = row[index]
    if (!/^-?\d+(?:\.\d+)?$/.test(v) || Math.abs(Number(v)) > Number.MAX_SAFE_INTEGER) return NaN
    return Number(v) * scale
  }
}

function report(names: string[]) {
  const start = timeColumn(names, 'start')
  const duration = timeColumn(names, 'duration')
  function column(...aliases: string[]) {
    const indices = names.flatMap((name, i) => (aliases.includes(name) ? [i] : []))
    if (indices.length > 1) throw new Error('nsight')
    return indices[0] ?? -1
  }
  const name = column('name'),
    device = column('device'),
    stream = column('strm', 'stream')
  const context = column('ctx', 'context'),
    pid = column('pid', 'process id')
  const grid = column('grdx', 'gridx', 'grid x'),
    block = column('blkx', 'blockx', 'block x')
  if ([name, device, stream, context, grid, block].some((i) => i < 0)) throw new Error('nsight')
  return (values: string[]) => {
    if (values.length !== names.length || !values[name] || !values[device]) return
    const ts = start(values),
      dur = duration(values)
    if (!Number.isFinite(ts) || !Number.isFinite(dur) || dur <= 0) return
    const id = (i: number) => (/^\d+$/.test(values[i]) ? values[i] : '')
    const ctx = id(context),
      strm = id(stream)
    // A context is not a PID. Reports without a process column must not
    // contribute to the per-process communication overlap statistic.
    const kernel = Number(id(grid)) > 0 && Number(id(block)) > 0
    return {
      ph: 'X',
      name: values[name],
      cat: kernel ? 'kernel' : 'CUDA activity',
      ts,
      dur,
      pid: id(pid),
      args: {
        device: values[device],
        stream: strm,
        ...(ctx
          ? {
              track_uuid: JSON.stringify([values[device], ctx, strm]),
              track_name: values[device] + ' · C' + ctx + ' · S' + (strm || '?'),
            }
          : {}),
      },
    }
  }
}

export function nsightReader() {
  let read: ReturnType<typeof report> | undefined
  return (line: string) => {
    const values = split(line)
    if (!read) {
      if (!values) throw new Error('nsight')
      read = report(values.map((v) => v.toLowerCase()))
      return null
    }
    // A repeated header can restart a clock or change units. Never read
    // a concatenated report under the first report's time scale.
    if (values?.some((v) => /^start\s*\(/i.test(v)) && values.some((v) => /^duration\s*\(/i.test(v)))
      throw new Error('nsight')
    return values ? read(values) : undefined
  }
}
