import Foundation

/// Only a verified Collector sample can add a host. A connection attempt,
/// history read or change to the startup preference never starts a session here.
final class ConnectionMemory {
  private static let hostsKey = "MikuFluxRememberedHosts"
  private static let autoKey = "MikuFluxAutoReconnect"
  private let defaults: UserDefaults?
  // The collector queue and WebKit's main thread share session state.
  private let lock = NSLock()
  private var available = Set<String>()
  private var remembered: Set<String>
  private enum Session { case awaitingSample, finished }
  private var sessions: [String: Session] = [:]

  init(defaults: UserDefaults?) {
    self.defaults = defaults
    remembered = Set(defaults?.stringArray(forKey: Self.hostsKey) ?? [])
  }

  private func save() {
    defaults?.set(remembered.sorted(), forKey: Self.hostsKey)
  }

  private static func flag(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
  }

  func setAutoReconnect(_ value: Any?) {
    if let enabled = Self.flag(value) { defaults?.set(enabled, forKey: Self.autoKey) }
  }

  func aliases(_ names: [String]) -> [String: Any] {
    lock.withLock {
      available.removeAll(keepingCapacity: true)
      let names = names.filter { SSHConfig.valid($0) && available.insert($0).inserted }
      if !remembered.isSubset(of: available) {
        remembered.formIntersection(available)
        save()
      }
      // Removing an alias while it is live must also retire pending samples.
      for name in sessions.keys where !available.contains(name) { sessions[name] = .finished }
      let enabled = Self.flag(defaults?.object(forKey: Self.autoKey)) ?? false
      return [
        "type": "aliases", "aliases": names,
        "remembered": remembered.sorted(), "autoReconnect": enabled,
      ]
    }
  }

  func requested(_ name: String) {
    lock.withLock {
      guard defaults != nil, available.contains(name), sessions[name] == nil else { return }
      sessions[name] = .awaitingSample
    }
  }

  func forget(_ name: String, preserveMemory: Bool = false) {
    lock.withLock {
      // Block late samples, retries and interval changes until the collector
      // acknowledges teardown. A forgotten offline host may be connected anew.
      if sessions[name] != nil { sessions[name] = .finished }
      if !preserveMemory, remembered.remove(name) != nil { save() }
    }
  }

  func observe(_ event: [String: Any]) {
    guard defaults != nil else { return }
    if event["type"] as? String == "status", let name = event["host"] as? String {
      let status = event["status"] as? String
      if status == "connecting" {
        // Handles an immediate reconnect queued behind a pending disconnect.
        requested(name)
      } else if status == "offline" || (status == "error" && event["retrying"] as? Bool == false) {
        lock.withLock { sessions[name] = nil }
      }
    } else if event["type"] as? String == "sample", let sample = event["sample"] as? [String: Any],
      let name = sample["host"] as? String, sample["demo"] as? Bool != true {
      lock.withLock {
        guard sessions[name] == .awaitingSample, available.contains(name) else { return }
        sessions[name] = .finished
        if remembered.insert(name).inserted { save() }
      }
    }
  }

  func resetSessions() {
    lock.withLock { sessions.removeAll() }
  }
}
