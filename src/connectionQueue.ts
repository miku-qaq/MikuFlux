export type ConnectionMode = 'all' | 'restore'

// Only batch handshakes consume a slot. Once the first sample arrives, a
// running monitor is independent. OpenSSH retries are owned by Collector.
export class ConnectionQueue {
  private aliases = new Set<string>()
  private saved = new Set<string>()
  private forgotten = new Set<string>()
  private waiting = new Set<string>()
  private batch = new Set<string>()
  private dialing = new Set<string>()
  readonly requested = new Set<string>()
  initialized = false
  autoReconnect = false

  configure(aliases: string[], remembered?: string[], autoReconnect?: boolean) {
    this.aliases = new Set(aliases)
    for (const name of this.waiting) if (!this.aliases.has(name)) this.waiting.delete(name)
    for (const name of this.requested) if (!this.aliases.has(name)) this.forgotten.add(name)
    if (!this.initialized) {
      this.autoReconnect = autoReconnect === true
      if (Array.isArray(remembered)) this.saved = new Set(remembered)
    }
    this.initialized = true
    for (const name of this.saved) if (!this.aliases.has(name)) this.saved.delete(name)
  }

  private targets(mode: ConnectionMode) {
    return [...this.aliases].filter(
      (name) =>
        !this.requested.has(name) && !this.waiting.has(name) && (mode === 'all' || this.saved.has(name)),
    )
  }

  state() {
    return {
      autoReconnect: this.autoReconnect,
      remembered: [...this.saved],
      allCount: this.targets('all').length,
      restoreCount: this.targets('restore').length,
      pending: this.waiting.size + this.batch.size,
      queued: [...this.waiting],
    }
  }

  begin(mode: ConnectionMode) {
    if (this.batch.size || this.waiting.size) return []
    const names = this.targets(mode)
    this.waiting = new Set(names)
    return names
  }

  take() {
    const next: string[] = []
    for (const name of this.waiting) {
      if (this.dialing.size >= 3) break
      this.waiting.delete(name)
      this.dialing.add(name)
      this.batch.add(name)
      this.requested.add(name)
      next.push(name)
    }
    return next
  }

  manual(name: string) {
    if (!this.aliases.has(name) || this.waiting.has(name) || this.requested.has(name)) return false
    this.requested.add(name)
    return true
  }

  remembers(name: string) {
    return this.saved.has(name)
  }

  // Forgetting a monitored host is sticky until a new explicit connection.
  // A queued entry has no collector session yet, so drop it before dispatch.
  forget(name: string) {
    if (this.requested.has(name)) this.forgotten.add(name)
    this.saved.delete(name)
    return this.waiting.delete(name)
  }

  sample(name: string) {
    if (!this.requested.has(name)) return false
    this.dialing.delete(name)
    const wasPending = this.batch.delete(name)
    if (this.forgotten.has(name) || this.saved.has(name) || !this.aliases.has(name)) return wasPending
    this.saved.add(name)
    return true
  }

  failed(name: string, retrying: boolean) {
    this.dialing.delete(name)
    // Keep a retrying first connection cancellable even during backoff.
    if (!retrying) this.stop(name, true)
  }

  stop(name: string, preserve = false) {
    if (!preserve) this.saved.delete(name)
    this.waiting.delete(name)
    this.forgotten.delete(name)
    this.dialing.delete(name)
    this.batch.delete(name)
    return this.requested.delete(name)
  }

  cancel() {
    const queued = [...this.waiting]
    const started = [...this.batch]
    for (const name of [...queued, ...started]) this.stop(name, true)
    return { queued, started }
  }
}
