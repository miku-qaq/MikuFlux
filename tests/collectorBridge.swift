// No network access. All configuration and child processes are local fixtures.
import Foundation

private typealias Object = [String: Any]

private final class Log {
    let condition = NSCondition()
    var events: [Object] = []
    func append(_ event: Object) {
        condition.lock()
        defer { condition.unlock() }
        events.append(event)
        condition.signal()
    }
    func take(_ match: (Object) -> Bool) -> Object {
        let end = Date().addingTimeInterval(5)
        condition.lock()
        defer { condition.unlock() }
        while true {
            if let index = events.firstIndex(where: match) { return events.remove(at: index) }
            if !condition.wait(until: end) { fatalError("Missing event, pending statuses: \(events.compactMap { $0["status"] })") }
        }
    }
    func sample(_ host: String, _ interval: Int = 1) -> Object {
        let event = take { row in
            guard let sample = row["sample"] as? Object else { return false }
            return sample["host"] as? String == host && sample["interval"] as? Int == interval
        }
        return event["sample"] as! Object
    }
    @discardableResult func status(_ host: String, _ state: String) -> String {
        let event = take { $0["host"] as? String == host && $0["status"] as? String == state }
        return event["error"] as? String ?? ""
    }
}

@main struct CollectorTests {
    static func main() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: root) }
        let directory = root.appendingPathComponent("more aliases")
        try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        let config = root.appendingPathComponent("config")
        let fake = root.appendingPathComponent("local-only")
        let probe = URL(fileURLWithPath: fm.currentDirectoryPath).appendingPathComponent("native/probe.py")
        try """
        # ignored
        Include "more aliases/*.conf"
        Host = local-one  local-two     # ignored
          HostName never-contact.invalid
        host * !prod ??? -option quoted* "word space" "lab-3"
        Host local-one LOCAL-ONE badkey flaky
        """.write(to: config, atomically: true, encoding: .utf8)
        try "HOST=from-include\nInclude config\n".write(to: directory.appendingPathComponent("a.conf"), atomically: true, encoding: .utf8)
        precondition(SSHConfig.aliases(config: config) == ["from-include","local-one","local-two","lab-3","badkey","flaky"])
        let symlink = root.appendingPathComponent("config-link")
        try fm.createSymbolicLink(at: symlink, withDestinationURL: config)
        precondition(SSHConfig.aliases(config: symlink) == SSHConfig.aliases(config: config))
        precondition(!SSHConfig.valid("$(echo invalid)") && !SSHConfig.valid("a/b") && !SSHConfig.valid("-F"))
        precondition(SSHConfig.valid("机器-7") && SSHConfig.valid("lab:222"))
        print("✓ Alias allow-list, globs, cyclic include, duplicate and option handling")

        let options = Collector.arguments("local-one", 1, 123)
        precondition(options.contains("-oUseKeychain=yes"))
        precondition(options.contains("-oStrictHostKeyChecking=yes") && options.contains("-oBatchMode=yes"))
        precondition(options.contains("-oForwardAgent=no") && options.contains("-oClearAllForwardings=yes"))
        precondition(options.last?.contains("local-one") == false && options[options.count - 2] == "local-one")
        precondition(!Collector.failure("Permission denied (publickey).").1)
        precondition(!Collector.failure("bash: python3: command not found").1)
        precondition(Collector.failure("ssh: connect to host xyz: Connection timed out").1)
        print("✓ SSH command boundaries and error classification")

        let raw = #"MF1 {"host":"bad","demo":true,"ts":120,"source":"sample","gpus":[{"index":2,"name":"Demo","vendor":"NVIDIA","util":0,"temp":true}],"processes":[{"gpu":3,"pid":22,"name":"a"}],"links":[{"from":0,"to":2,"kind":"NV4"}],"system":{"ts":100,"load":2.1}}"#
        let sample = ProbeWire.sample(Data(raw.utf8), host: "real", interval: 5, now: 1000)!
        let gpu = (sample["gpus"] as! [Object])[0]
        precondition(sample["host"] as! String == "real" && sample["demo"] == nil)
        precondition(sample["processes"] is NSNull && (sample["links"] as! [Object]).isEmpty)
        precondition(gpu["util"] as! Int == 0 && gpu["temp"] is NSNull && gpu["tx"] is NSNull)
        precondition((sample["system"] as! Object)["ts"] as! Int == 980)
        precondition(ProbeWire.sample(Data("MF1 invalid".utf8), host: "x", interval: 1, now: 0) == nil)
        precondition(ProbeWire.sample(Data("banner".utf8), host: "x", interval: 1, now: 0) == nil)
        precondition(JSONSerialization.isValidJSONObject(sample))
        print("✓ Wire schema, host pinning, missing metrics, unsupported process mappings and malformed input")

        let hints: [Any] = ["pytorch", "pytorch-autograd", "pt_autograd_3", "pytorch\n", NSNull(), 1]
        var records: [Object] = hints.enumerated().map { index, hint in
            ["gpu": 0, "pid": 101 + index, "name": "python", "framework": hint, "threads": ["raw-comm"]]
        }
        records.append(["gpu": 0, "pid": 201, "name": "legacy"])
        let body: Object = ["ts": 100, "source": "fixture", "processes": records,
                            "gpus": [["index": 0, "vendor": "NVIDIA", "name": "fixture"]]]
        let wire = ProbeWire.prefix + (try JSONSerialization.data(withJSONObject: body))
        let verified = ProbeWire.sample(wire, host: "test", interval: 1, now: 101)!
        let verifiedRows = verified["processes"] as! [Object]
        precondition(verifiedRows.count == records.count)
        precondition(verifiedRows[0]["framework"] as? String == "pytorch")
        precondition(verifiedRows[1]["framework"] as? String == "pytorch-autograd")
        precondition(verifiedRows.dropFirst(2).allSatisfy { $0["framework"] is NSNull })
        precondition(verifiedRows.allSatisfy { $0["threads"] == nil })
        print("✓ Framework hint allow-list and legacy or invalid process fields")

        let invalidMetrics = #"MF1 {"ts":10,"source":"NVML + nvidia-smi","note":"Partial GPU query.","gpus":[{"index":0,"name":"legacy","vendor":"NVIDIA","util":4294967295,"memUtil":101,"memUsed":99,"memTotal":8,"rx":-1,"tx":0,"powerLimit":0},{"index":2,"name":"fixture","vendor":"NVIDIA","util":100,"memUsed":0,"memTotal":32}],"processes":null,"system":{"cpu":-1,"cores":8,"swapTotal":0,"swapUsed":0}}"#
        let partial = ProbeWire.sample(Data(invalidMetrics.utf8), host: "sample", interval: 1, now: 10)!
        let inventory = partial["gpus"] as! [Object]
        precondition(inventory.count == 2 && partial["processes"] is NSNull)
        precondition(partial["note"] as? String == "Partial GPU query.")
        precondition(partial["source"] as? String == "NVML + nvidia-smi")
        for key in ["util", "memUtil", "memUsed", "rx", "powerLimit"] {
            precondition(inventory[0][key] is NSNull)
        }
        precondition(inventory[0]["tx"] as? Int == 0 && inventory[1]["util"] as? Int == 100)
        let system = partial["system"] as! Object
        precondition(system["cpu"] is NSNull && system["swapTotal"] as? Int == 0)
        let noCards = #"MF1 {"ts":11,"source":"nvidia-smi","gpus":[],"processes":[]}"#
        precondition(ProbeWire.sample(Data(noCards.utf8), host: "sample", interval: 1, now: 11)?["processes"] is NSNull)
        print("✓ Partial inventory, impossible telemetry, sensor sentinels and valid zeros")

        var clock = ProbeClock()
        precondition(clock.accepts(remote: 12000, now: 1000, interval: 1))
        precondition(clock.accepts(remote: 13000, now: 2000, interval: 1))
        precondition(!clock.accepts(remote: 13000, now: 2001, interval: 1))
        precondition(!clock.accepts(remote: 12999, now: 2001, interval: 1))
        precondition(!clock.accepts(remote: 14000, now: 8000, interval: 1))
        precondition(clock.accepts(remote: 19000, now: 8001, interval: 1))
        print("✓ Clock skew, stale backlog and out-of-order frames")

        let smi = root.appendingPathComponent("nvidia-smi")
        try """
        #!/bin/sh
        case "$1" in
          --query-gpu=*) echo '0, MockGPU, GPU-unit-0, 91, 32768, 49140, 68, 00000000:02:00.0, 75, 245, 300, 1700, 8999, 4, 16, 0, Disabled' ;;
          --query-compute-apps=*) echo 'GPU-unit-0, 77777777, 32768, /bin/worker' ;;
          dmon) echo '0 137 -' ;;
          *) exit 1 ;;
        esac
        """.write(to: smi, atomically: true, encoding: .utf8)
        try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: smi.path)
        try """
        #!/bin/sh
        set -eu
        for arg in "$@"; do
            case "$arg" in
                badkey) echo 'Host key verification failed. hidden-value' >&2; exit 255 ;;
                flaky) echo 'Connection refused.' >&2; exit 255 ;;
            esac
        done
        echo 'ignored banner'
        export PATH="$(dirname "$0"):$PATH"
        exec /bin/sh -c "exec $arg"
        """.write(to: fake, atomically: true, encoding: .utf8)
        try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: fake.path)
        let log = Log()
        let collector = Collector(config: config, ssh: fake, probe: probe, emit: log.append)
        collector.connect("not-listed", interval: 1)
        precondition(log.status("not-listed", "error").contains("alias"))
        collector.connect("local-one", interval: -1)
        precondition(log.status("local-one", "error").contains("interval"))
        collector.connect("local-one", interval: 1)
        collector.connect("local-two", interval: 2)
        log.status("local-one", "online")
        log.status("local-two", "online")
        let first = log.sample("local-one")
        let card = (first["gpus"] as! [Object])[0]
        precondition(card["index"] as! Int == 0 && card["util"] as! Int == 91)
        precondition(card["rx"] as! Int == 137 && card["tx"] is NSNull)
        precondition((first["processes"] as! [Object]).first?["name"] as? String == "worker")
        _ = log.sample("local-two", 2)
        let second = log.sample("local-one")
        precondition((second["ts"] as! Int) > (first["ts"] as! Int))
        collector.connect("local-two", interval: 10)
        _ = log.sample("local-two", 10)
        collector.disconnect("local-two")
        log.status("local-two", "offline")
        print("✓ Local two-host streaming, interval change, disconnect and stdin probe delivery")

        collector.connect("badkey", interval: 1)
        let error = log.status("badkey", "error")
        precondition(error.contains("fingerprint") && !error.contains("hidden-value") && !error.contains("Retrying"))
        collector.connect("flaky", interval: 1)
        precondition(log.status("flaky", "error").contains("Retrying in 1s."))
        precondition(log.status("flaky", "error").contains("Retrying in 2s."))
        collector.stopAll()
        print("✓ Permanent error redaction, exponential retry and shutdown")
    }
}
