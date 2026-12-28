// No network access. All configuration and child processes are local fixtures.
import Foundation

private typealias Object = [String: Any]

private func checkCPUModel() throws {
    func model(_ value: Any?) throws -> String? {
        var stats: Object = ["cores": 48, "cpu": 0, "serial": "private", "cpuinfo": "private"]
        stats["cpuModel"] = value
        let row: Object = ["ts": 7, "source": "fixture", "gpus": [Object](), "system": stats]
        let line = ProbeWire.prefix + (try JSONSerialization.data(withJSONObject: row))
        let sample = ProbeWire.sample(line, host: "fixture", interval: 1, now: 11, hints: false)!
        let result = sample["system"] as! Object
        precondition(result["cores"] as? Int == 48 && result["cpu"] as? Int == 0)
        precondition(result["serial"] == nil && result["cpuinfo"] == nil)
        precondition(result["cpuModel"] == nil || result["cpuModel"] is String)
        return result["cpuModel"] as? String
    }
    let limit = String(repeating: "A", count: 160)
    for name in ["Intel(R) Xeon(R) Gold 6430 @ 2.10GHz", "AMD Ryzen 7 w/ Radeon Graphics",
                 "Cortex-A55 + Cortex-A76", "鲲鹏 920", limit] {
        let result = try model(name)
        precondition(result == name)
    }
    let trimmed = try model("  AMD   EPYC  9654  ")
    precondition(trimmed == "AMD EPYC 9654")
    for value in [nil, NSNull(), false, 5, ["CPU"], ["model": "CPU"], "", "   ", "0", "0xA3", " N/A ",
                  "Unknown", "NA", "[Not Supported]", "Unknown + Cortex-A55", "CPU\nSerial: x",
                  "CPU\u{0000}x", "CPU\u{202E}x", "CPU\u{2028}x", "CPU\u{FFFD}", "Serial xyz",
                  "UUID xyz", "Serial: xyz", limit + "x"] as [Any?] {
        let result = try model(value)
        precondition(result == nil, "Invalid CPU name accepted")
    }
    print("✓ Optional CPU model, model length, placeholder and control filtering, legacy system metrics")
}

private func checkPciLocality() throws {
    func validated(_ rows: [Object]) throws -> [Object] {
        let body: Object = ["ts": 7, "source": "fixture", "gpus": rows]
        let packet = ProbeWire.prefix + (try JSONSerialization.data(withJSONObject: body))
        let sample = ProbeWire.sample(packet, host: "fixture", interval: 1, now: 11)!
        precondition(JSONSerialization.isValidJSONObject(sample))
        return sample["gpus"] as! [Object]
    }
    let chain = ["0000:00:1c.0", "0000:02:00.0"]
    let first: Object = ["index": 4, "vendor": "NVIDIA", "name": "fixture", "util": 7,
        "bus": "00000000:AF:00.0", "uuid": "GPU-A", "numa": 1, "numaSource": "sysfs",
        "pciPath": chain, "sysfsPath": "private"]
    let second: Object = ["index": 8, "vendor": "NVIDIA", "name": "fixture", "bus": "0000:00:07.0",
        "uuid": "GPU-B", "numa": 0, "numaSource": "topo", "pciPath": [String]()]
    let verified = try validated([first, second])
    precondition(verified[0]["numa"] as? Int == 1 && verified[0]["numaSource"] as? String == "sysfs")
    precondition(verified[0]["pciPath"] as? [String] == chain && verified[0]["sysfsPath"] == nil)
    precondition(verified[1]["numa"] as? Int == 0 && verified[1]["numaSource"] as? String == "topo")
    precondition(verified[1]["pciPath"] as? [String] == [])
    for path in [["0000:00:1c.0", "0000:00:0d.0"], ["0000:02:00.0", "0000:02:00.0"],
                 ["0000:af:01.0"], ["0000:af:00.0"], ["0000:00:07.0"], ["0001:00:01.0"],
                 ["0000:00:0a.8"], ["0000:00:20.0"], ["0000:00:01.0\n"], ["private"],
                 (0...16).map { String(format: "0000:%02x:00.0", $0) }] {
        var bad = first
        bad["pciPath"] = path
        let rows = try validated([bad, second])
        precondition(rows[0]["pciPath"] == nil && rows[0]["numa"] as? Int == 1)
        precondition(rows[0]["util"] as? Int == 7 && rows[1]["pciPath"] as? [String] == [])
    }
    for value in [-1, 65536, true, 0.5, "1", NSNull()] as [Any] {
        var bad = first
        bad["numa"] = value
        let row = try validated([bad])[0]
        precondition(row["numa"] == nil && row["numaSource"] == nil && row["pciPath"] as? [String] == chain)
    }
    var bad = first
    bad["numaSource"] = "private"
    let untrusted = try validated([bad])[0]
    precondition(untrusted["numa"] == nil && untrusted["numaSource"] == nil)
    for (key, value) in [("bus", "0000:af:00.0"), ("uuid", "GPU-A")] {
        var duplicate = second
        duplicate[key] = value
        let rows = try validated([first, duplicate])
        precondition(rows.allSatisfy { $0["numa"] == nil && $0["pciPath"] == nil })
    }
    for (key, value) in [("vendor", "Ascend"), ("bus", "/sys/devices/fake"), ("bus", "a0000000:af:00.0")] {
        var invalid = first
        invalid[key] = value
        let row = try validated([invalid])[0]
        precondition(row["numa"] == nil && row["pciPath"] == nil && row["util"] as? Int == 7)
    }
    print("✓ NUMA provenance, direct PCI roots, ordered bridge chains and ambiguous endpoint rejection")
}

private func checkStepSeries(_ observed: Object, normalized: Object) {
    let clean = normalized["series"] as! [Object]
    precondition(clean.count == 3 && clean.compactMap { $0["step"] as? Int } == [0, 3, 7])
    precondition(clean[0]["loss"] as? Double == 0 && clean[0]["lr"] as? Double == 1e12)
    precondition(clean[1].count == 1 && clean[2]["loss"] as? Double == 0.419 && clean[2]["lr"] as? Double == 0.001)
    let secondPass = JobObservation.clean(normalized, remote: 100)!
    precondition((secondPass["series"] as? [Object])?.count == 3)
    precondition(JSONSerialization.isValidJSONObject(secondPass))

    let final: Object = ["step": 7, "loss": 0.419, "lr": 0.001]
    func rejects(_ points: Any) {
        var invalid = observed
        invalid["series"] = points
        let result = JobObservation.clean(invalid, remote: 100)!
        precondition(result["series"] == nil && result["step"] as? Int == 7 && result["loss"] as? Double == 0.419)
        precondition(JSONSerialization.isValidJSONObject(result))
    }
    rejects(NSNull())
    rejects([Object]())
    rejects([final])
    rejects(["raw", final] as [Any])
    rejects([["step": 3], ["step": 3], final] as [Object])
    rejects([["step": 3], ["step": 2], final] as [Object])
    for value in [-1, false, 3.0, 1.5, "3", 7, 8, Int.max, Double.nan, NSNull()] as [Any] {
        rejects([["step": value], final] as [Object])
    }
    for key in ["loss", "lr"] {
        for value in [true, -0.1, 1e12 + 1, "1.25", NSNull(), Double.nan, Double.infinity, [0]] as [Any] {
            rejects([["step": 1, key: value], final] as [Object])
        }
        var wrong = final
        wrong[key] = nil
        rejects([["step": 1], wrong] as [Object])
        wrong[key] = 0.5
        rejects([["step": 1], wrong] as [Object])
    }
    rejects([["step": 1, "path": "private"], final] as [Object])
    rejects([["loss": 1], final] as [Object])
    rejects([["step": 1], ["step": 6, "loss": 0.419, "lr": 0.001]] as [Object])
    precondition(JobObservation.clean(observed, remote: 89)?["series"] == nil)
    precondition(JobObservation.clean(observed, remote: 3000, elapsed: 1)?["series"] == nil)
    for (key, value) in [("output", "pipe"), ("stepScope", "mismatch"), ("stepScope", "unknown"),
                         ("world", 1), ("rank", true), ("step", 7.0), ("lr", false)] as [(String, Any)] {
        var bad = observed
        bad[key] = value
        precondition(JobObservation.clean(bad, remote: 100)?["series"] == nil)
    }
    var single = observed
    single["stepScope"] = nil
    precondition(JobObservation.clean(single, remote: 100)?["series"] == nil)
    for key in ["rank", "world", "runId"] { single[key] = nil }
    precondition((JobObservation.clean(single, remote: 100)?["series"] as? [Object])?.count == 3)
    single["stepScope"] = "mismatch"
    precondition(JobObservation.clean(single, remote: 100)?["series"] == nil)
    single["stepScope"] = nil
    single["loss"] = nil
    single["lr"] = nil
    precondition(JobObservation.clean(single, remote: 100)?["series"] == nil)
    let maxStep = 9_007_199_254_740_991
    single["step"] = maxStep
    single["series"] = (0..<32).map { ["step": maxStep - 31 + $0] }
    precondition((JobObservation.clean(single, remote: 100)?["series"] as? [Object])?.count == 32)
    single["lr"] = Double.nan
    precondition(JobObservation.clean(single, remote: 100)?["series"] == nil)
    single["lr"] = nil
    single["series"] = (0..<33).map { ["step": maxStep - 32 + $0] }
    precondition(JobObservation.clean(single, remote: 100)?["series"] == nil)
    print("✓ Logged step series bounds, strict ordering, rank ownership and exact latest metrics")
}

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
        Host local-one LOCAL-ONE badkey flaky denied keychain empty-agent refused-sign too-many identity warned
        """.write(to: config, atomically: true, encoding: .utf8)
        try "HOST=from-include\nInclude config\n".write(to: directory.appendingPathComponent("a.conf"), atomically: true, encoding: .utf8)
        precondition(SSHConfig.aliases(config: config) == ["from-include","local-one","local-two","lab-3","badkey","flaky",
                                                           "denied","keychain","empty-agent","refused-sign","too-many","identity","warned"])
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
        precondition(options.contains("-T") && options.contains("-oUpdateHostKeys=no"))
        precondition(options.contains("-oPermitLocalCommand=no") && options.contains("-oControlPath=none"))
        precondition(!options.contains(where: { $0.hasPrefix("-v") || $0.hasPrefix("-oLogLevel") }))
        precondition(options.last?.contains("local-one") == false && options[options.count - 2] == "local-one")
        precondition(!Collector.failure("Permission denied (publickey).").1)
        precondition(!Collector.failure("bash: python3: command not found").1)
        precondition(Collector.failure("ssh: connect to host xyz: Connection timed out").1)
        print("✓ SSH command boundaries and error classification")

        let rejected = "hidden-user@hidden-host: Permission denied (publickey)."
        let evidence: [(String, SSHFailure)] = [
            ("Permission denied", .auth),
            (rejected, .auth),
            ("No more authentication methods to try.", .auth),
            ("User interaction is not allowed.\n" + rejected, .authKeychain),
            ("SecKeychain: errSecInteractionNotAllowed", .authKeychain),
            ("The keychain is locked.\n" + rejected, .authKeychain),
            ("get_agent_identities: agent contains no identities\n" + rejected, .authAgentEmpty),
            ("The agent has no identities.", .authAgentEmpty),
            ("agent returned 0 keys", .authAgentEmpty),
            ("Error connecting to agent: Connection refused\n" + rejected, .authAgent),
            ("sign_and_send_pubkey: signing failed for hidden-key from agent: agent refused operation", .authAgent),
            ("Too many authentication failures", .authLimit),
            ("Load key \"/hidden/path\": incorrect passphrase supplied to decrypt private key", .authIdentity),
            ("WARNING: UNPROTECTED PRIVATE KEY FILE!", .authIdentity),
            ("Warning: Identity file /hidden/path not accessible: Permission denied.", .authIdentity),
            ("No such identity: /hidden/path: No such file or directory", .authIdentity),
            ("Host key verification failed.\n" + rejected, .hostKey),
            ("bash: python3: Permission denied", .python),
            ("Bad owner or permissions on /hidden/config", .config),
        ]
        for (raw, expected) in evidence {
            let issue = SSHFailure.classify(raw)
            let (message, retry) = Collector.failure(raw)
            precondition(issue == expected && !retry)
            precondition(!message.contains("hidden") && !message.contains("/") && !message.contains("@"))
            if let reason = issue.authReason { precondition(reason == issue.streamReason) }
        }
        let advice = Collector.failure(rejected).0
        precondition(advice.contains("If using Keychain") && advice.contains("If using an SSH agent"))
        precondition(!advice.contains("is locked") && !advice.contains("no identities"))
        precondition(SSHFailure.classify("No such identity: /hidden\nConnection refused") == .refused)
        precondition(SSHFailure.classify("No such identity: /hidden", afterLogin: true) == .ssh)
        var diagnostics = Data()
        SSHFailure.capture([UInt8](repeating: 120, count: 65_536)[...], in: &diagnostics)
        SSHFailure.capture(Array("\nThe agent has no identities.\n".utf8)[...], in: &diagnostics)
        SSHFailure.capture(Array(rejected.utf8)[...], in: &diagnostics)
        precondition(diagnostics.count == 16_384)
        precondition(SSHFailure.classify(String(decoding: diagnostics, as: UTF8.self)) == .authAgentEmpty)
        print("✓ Shared SSH diagnostics use explicit evidence, bounded stderr and fixed messages")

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
        try checkCPUModel()
        try checkPciLocality()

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

        let observation: Object = ["started": 8192, "scope": "owner", "family": "Qwen",
            "launcher": "Megatron", "cpu": 215.7, "sm": 0, "mem": 31, "smAt": 80, "smSource": "nvml", "tp": 2,
            "heads": 32, "layers": 48, "step": 7, "loss": 0.419, "lr": 0.001, "total": 200,
            "series": [["step": 0, "loss": 0, "lr": 1e12], ["step": 3],
                       ["step": 7, "loss": 0.419, "lr": 0.001]] as [Object],
            "rank": 0, "world": 8, "runId": "00112233445566778899aabb", "config": true,
            "phase": "forward", "activeLayer": 0, "stepScope": "matched",
            "logAt": 91, "output": "file", "text": "private", "args": "private", "paths": "private"]
        var withJob = body
        withJob["processes"] = [["pid": 9, "gpu": 0, "name": "python", "observation": observation] as Object]
        let packet = ProbeWire.prefix + (try JSONSerialization.data(withJSONObject: withJob))
        let normalized = ProbeWire.sample(packet, host:"fixture", interval:1, now:100)!
        let job = (normalized["processes"] as! [Object])[0]["observation"] as! Object
        checkStepSeries(observation, normalized: job)
        precondition(job["sm"] as? Double == 0 && job["mem"] as? Double == 31)
        precondition(job["loss"] as? Double == 0.419 && job["total"] as? Int == 200)
        precondition(job["layers"] as? Int == 48 && job["family"] as? String == "Qwen")
        precondition(job["phase"] as? String == "forward" && job["activeLayer"] as? Int == 0)
        precondition(job["config"] as? Bool == true && job["runId"] as? String == "00112233445566778899aabb")
        precondition(job["rank"] as? Int == 0 && job["world"] as? Int == 8)
        precondition(job["stepScope"] as? String == "matched")
        precondition(job["smSource"] as? String == "nvml")
        precondition(JobObservation.clean(observation, remote:5100)?["smSource"] == nil)
        var shared = observation
        shared["smSource"] = "private"
        precondition(JobObservation.clean(shared, remote:100)?["smSource"] == nil)
        shared["stepScope"] = "mismatch"
        let mismatch = JobObservation.clean(shared, remote:100)!
        precondition(mismatch["stepScope"] as? String == "mismatch" && mismatch["step"] as? Int == 7)
        precondition(["lr", "loss", "total", "phase", "activeLayer", "series"].allSatisfy { mismatch[$0] == nil })
        shared["stepScope"] = "unfiltered"
        precondition(JobObservation.clean(shared, remote:100)?["stepScope"] == nil)
        precondition(job["text"] == nil && job["args"] == nil && job["paths"] == nil)
        let off = ProbeWire.sample(packet, host:"fixture", interval:1, now:100, hints:false)!
        let filtered = (off["processes"] as! [Object])[0]["observation"] as! Object
        precondition(filtered["sm"] != nil && filtered["step"] == nil && filtered["family"] == nil)
        let privateKeys = ["world", "rank", "runId", "config", "phase", "activeLayer", "stepScope", "series"]
        precondition(privateKeys.allSatisfy { filtered[$0] == nil })
        for scope in ["other","unknown"] {
            var foreign = observation
            foreign["scope"] = scope
            let restricted = JobObservation.clean(foreign,remote:100)!
            precondition(restricted["cpu"] as? Double == 215.7 && restricted["mem"] != nil)
            precondition(privateKeys.allSatisfy { restricted[$0] == nil })
            precondition(restricted["output"] == nil && restricted["family"] == nil &&
                restricted["loss"] == nil && restricted["tp"] == nil && restricted["step"] == nil)
        }
        var dirty = observation
        for (k,v) in ["family":"other-model", "layers":true, "tp":-1, "seq":1.3, "sm":101,
                      "mem":true, "loss":-2, "total":6, "output":"private"] as Object { dirty[k]=v }
        let rejectedFields = JobObservation.clean(dirty,remote:100)!
        for key in ["family","layers","tp","seq","sm","smAt","mem","loss","total","output"] {
            precondition(rejectedFields[key] == nil)
        }
        precondition(JobObservation.clean(observation,remote:5100)?["sm"] == nil)
        precondition(JobObservation.clean(observation,remote:89)?["step"] == nil)
        precondition(JobObservation.clean(observation,remote:3000,elapsed:1)?["step"] == nil)
        precondition(JobObservation.clean(observation,remote:3000,elapsed:3)?["step"] as? Int == 7)
        let stale = JobObservation.clean(observation,remote:3000,elapsed:1)!
        precondition(stale["config"] == nil && stale["layers"] == nil && stale["activeLayer"] == nil)
        precondition(rejectedFields["step"] == nil)
        dirty["started"] = 0
        precondition(JobObservation.clean(dirty,remote:100) == nil)
        print("✓ Job identity, timestamp bounds, ownership, field allow-list and privacy switch")

        for id in ["short", "private-value-goes-here!", "00112233445566778899AABB", "00112233445566778899aab\n"] {
            var changed = observation
            changed["runId"] = id
            precondition(JobObservation.clean(changed, remote:100)?["runId"] == nil)
        }
        for (key, val) in [("rank", 8), ("rank", -1), ("rank", true), ("world", 1), ("world", 65537)] as [(String, Any)] {
            var changed = observation
            changed[key] = val
            let row = JobObservation.clean(changed,remote:100)!
            precondition(row["runId"] == nil && row["rank"] == nil && row["world"] == nil && row["stepScope"] == nil)
        }
        var phase = observation
        phase["activeLayer"] = 48
        phase["launcher"] = "UniAP"
        let outOfRange = JobObservation.clean(phase,remote:100)!
        precondition(outOfRange["activeLayer"] == nil && outOfRange["launcher"] as? String == "UniAP")
        phase["activeLayer"] = 1
        phase["phase"] = "optimizer"
        precondition(JobObservation.clean(phase,remote:100)?["activeLayer"] == nil)
        phase["phase"] = "unknown"
        phase["config"] = 1
        let unsupported = JobObservation.clean(phase,remote:100)!
        precondition(unsupported["activeLayer"] == nil && unsupported["phase"] == nil && unsupported["config"] == nil)
        print("✓ Distributed rank bounds, opaque run IDs and log-only stage evidence")

        var dispatched = observation
        for key in ["phase", "activeLayer", "runId"] { dispatched[key] = nil }
        dispatched["experts"] = 2
        let route: Object = ["peer": 1, "expert": 5, "tokens": 64]
        dispatched["route"] = route
        var sampleWithRoute = body
        sampleWithRoute["processes"] = [["pid": 9, "gpu": 0, "name": "python", "observation": dispatched] as Object]
        let routedPacket = ProbeWire.prefix + (try JSONSerialization.data(withJSONObject: sampleWithRoute))
        let routed = ProbeWire.sample(routedPacket, host:"fixture", interval:1, now:100)!
        let routedJob = (routed["processes"] as! [Object])[0]["observation"] as! Object
        precondition(routedJob["route"] as? [String: Int] == ["peer": 1, "expert": 5, "tokens": 64])
        precondition(JobObservation.clean(dispatched,remote:100,hints:false)?["route"] == nil)
        precondition(JobObservation.clean(dispatched,remote:3000,elapsed:1)?["route"] == nil)
        for (key, val) in ["phase":"forward", "activeLayer":0, "scope":"other", "output":"tty",
                           "rank":8, "world":1, "step":-1, "logAt":101] as Object {
            var changed = dispatched
            changed[key] = val
            let result = JobObservation.clean(changed,remote:100)!
            precondition(result["route"] == nil && result["phase"] == nil)
        }
        for (key, val) in [("peer", 8), ("peer", -1), ("expert", 65536), ("tokens", 2147483648),
                           ("tokens", -1), ("tokens", true), ("tokens", 2.0), ("tokens", "3"),
                           ("text", "private")] as [(String, Any)] {
            var invalid = route
            invalid[key] = val
            dispatched["route"] = invalid
            precondition(JobObservation.clean(dispatched,remote:100)?["route"] == nil)
        }
        dispatched["route"] = ["peer": 0, "expert": 0, "tokens": 0]
        let local = JobObservation.clean(dispatched,remote:100)!
        precondition(local["route"] as? [String: Int] == ["peer": 0, "expert": 0, "tokens": 0])
        print("✓ Explicit MoE dispatch, local expert count, owner restrictions and conflicting events")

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
                denied) echo 'hidden-user@hidden-host: Permission denied (publickey).' >&2; exit 255 ;;
                keychain) echo 'User interaction is not allowed. hidden-value' >&2; exit 255 ;;
                empty-agent) echo 'The agent has no identities. hidden-value' >&2; exit 255 ;;
                refused-sign) echo 'Agent refused operation for hidden-key' >&2; exit 255 ;;
                too-many) echo 'Too many authentication failures. hidden-value' >&2; exit 255 ;;
                identity) echo 'Load key "/hidden/path": invalid format' >&2; exit 255 ;;
                warned)
                    echo 'No such identity: /hidden/path' >&2
                    echo 'MF1 {"ts":1000,"source":"test","gpus":[]}'
                    exit 255 ;;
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
        for (host, reason) in [("denied","auth"), ("keychain","authKeychain"), ("empty-agent","authAgentEmpty"),
                               ("refused-sign","authAgent"), ("too-many","authLimit"), ("identity","authIdentity")] {
            collector.connect(host, interval: 1)
            let event = log.take { $0["host"] as? String == host && $0["status"] as? String == "error" }
            precondition(event["reason"] as? String == reason && event["retrying"] as? Bool == false)
            precondition(event.count == 6 && !String(describing: event).contains("hidden"))
        }
        collector.connect("warned", interval: 1)
        log.status("warned", "online")
        precondition(log.status("warned", "error").contains("Retrying in 1s."))
        collector.disconnect("warned")
        print("✓ Auth causes survive the local bridge without raw logs, successful login clears key warnings")
        collector.connect("flaky", interval: 1)
        precondition(log.status("flaky", "error").contains("Retrying in 1s."))
        precondition(log.status("flaky", "error").contains("Retrying in 2s."))
        collector.stopAll()
        print("✓ Permanent error redaction, exponential retry and shutdown")
    }
}
