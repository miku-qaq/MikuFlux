import Foundation

@main
struct ConnectionMemoryTest {
  static func main() {
    let suite = CommandLine.arguments[1]
    precondition(suite.hasPrefix("app.mikuflux.test.connections."))
    let defaults = UserDefaults(suiteName: suite)!
    let memory = ConnectionMemory(defaults: defaults)
    let alpha = "compute-a", beta = "compute-b", gamma = "compute-c"
    let names = [alpha, beta, gamma, "训练-1"]
    func check(_ expected: [String], auto: Bool, aliases: [String]? = nil) {
      let response = memory.aliases(aliases ?? names)
      precondition(response["type"] as? String == "aliases")
      precondition(response["aliases"] as? [String] == (aliases ?? names))
      precondition(response["remembered"] as? [String] == expected.sorted())
      precondition(response["autoReconnect"] as? Bool == auto)
    }
    func status(_ name: String, _ state: String, retry: Bool = false) {
      memory.observe(["type": "status", "host": name, "status": state, "retrying": retry])
    }
    func sample(_ name: String) {
      memory.observe(["type": "sample", "sample": ["host": name, "remoteTs": 42]])
    }
    switch CommandLine.arguments[2] {
    case "seed":
      check([], auto: false)
      memory.setAutoReconnect("true")
      memory.setAutoReconnect(1)
      check([], auto: false)
      memory.setAutoReconnect(true)
      sample(alpha)
      memory.requested(alpha)
      status(alpha, "connecting")
      status(alpha, "online")
      memory.observe(["type": "history", "sample": ["host": alpha]])
      memory.observe(["type": "sample", "sample": ["host": alpha, "demo": true]])
      for name in ["foreign", "-bad", "*", String(repeating: "x", count: 256)] {
        memory.requested(name)
        sample(name)
      }
      memory.requested(gamma)
      status(gamma, "error")
      sample(gamma)
      check([], auto: true)
      sample(alpha)
      sample(alpha)
      memory.requested(beta)
      status(beta, "error", retry: true)
      status(beta, "connecting")
      sample(beta)
      status(alpha, "error")
      memory.resetSessions()
      check([alpha, beta], auto: true)
      precondition(defaults.synchronize())
    case "restore":
      check([alpha, beta], auto: true)
      memory.setAutoReconnect(false)
      memory.requested(alpha)
      memory.forget(alpha, preserveMemory: true)
      status(alpha, "offline")
      check([alpha, beta], auto: false)
      memory.requested(beta)
      memory.forget(beta)
      sample(beta)
      memory.requested(beta)
      status(beta, "connecting")
      sample(beta)
      check([alpha], auto: false)
      // User starts a new session before the old offline acknowledgement arrives.
      status(beta, "offline")
      status(beta, "connecting")
      sample(beta)
      check([alpha, beta], auto: false)
      memory.requested(gamma)
      memory.forget(gamma, preserveMemory: true)
      sample(gamma)
      status(gamma, "offline")
      memory.forget(alpha)
      status(alpha, "offline")
      sample(alpha)
      check([beta], auto: false)
      memory.requested("训练-1")
      sample("训练-1")
      check([beta, "训练-1"], auto: false)
      check(["训练-1"], auto: false, aliases: ["训练-1"])
      sample(beta)
      check(["训练-1"], auto: false)
      precondition(defaults.synchronize())
    case "verify":
      check(["训练-1"], auto: false)
      let qa = ConnectionMemory(defaults: nil)
      qa.setAutoReconnect(true)
      _ = qa.aliases(names)
      qa.requested(alpha)
      qa.observe(["type": "sample", "sample": ["host": alpha]])
      let result = qa.aliases(names)
      precondition(result["autoReconnect"] as? Bool == false)
      precondition(result["remembered"] as? [String] == [])
      let domain = defaults.persistentDomain(forName: suite)!
      precondition(Set(domain.keys) == ["MikuFluxAutoReconnect", "MikuFluxRememberedHosts"])
      let tooLong = String(repeating: "z", count: 256)
      defaults.set([alpha, alpha, "*", "-F", tooLong, "missing"], forKey: "MikuFluxRememberedHosts")
      defaults.set("true", forKey: "MikuFluxAutoReconnect")
      let damaged = ConnectionMemory(defaults: defaults).aliases(names + [alpha, "*", "-F", tooLong])
      precondition(damaged["aliases"] as? [String] == names)
      precondition(damaged["remembered"] as? [String] == [alpha])
      precondition(damaged["autoReconnect"] as? Bool == false)
      print("✓ Connection memory across launches, first sample, opt-in, cancellation, retry, pruning and QA isolation")
    case "cleanup":
      defaults.removePersistentDomain(forName: suite)
      precondition(defaults.synchronize())
    default: fatalError("Unknown test phase")
    }
  }
}
