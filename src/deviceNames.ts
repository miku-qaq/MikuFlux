// Keep the source model intact for the inspector. A vendor fallback from the
// collector (e.g. "NVIDIA") by itself cannot identify a device model.
export function modelName(value?: string | null) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}\ufffd]/u.test(value)) return ''
  const name = value.trim().replace(/\s+/g, ' ')
  return /^(?:[-—]+|\[?(?:n\/?a|unavailable|not (?:found|available|supported)|unknown(?: error)?|none|null|insufficient permissions|gpu is lost)\]?|nvidia|ascend|gpu|npu|cpu)$/i.test(
    name,
  )
    ? ''
    : name
}

// Short forms are for constrained labels only. Keep variant and capacity
// suffixes rather than deriving hardware details from device IDs or RAM.
export function gpuLabel(value?: string | null) {
  return modelName(value)
    .replace(/^NVIDIA\s+/i, '')
    .replace(/^(?:GeForce|Tesla)\s+/i, '')
}

export function cpuLabel(value?: string | null) {
  return modelName(value)
    .replace(/\((?:R|TM)\)|[®™]/gi, '')
    .replace(/\s+CPU\s+@\s+\d+(?:\.\d+)?\s*[MG]Hz\b/gi, '')
    .replace(/\s+\d+-Core Processor\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}
