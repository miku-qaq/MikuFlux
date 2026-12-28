import Foundation
import Darwin

/// Discover concrete alias tokens only. OpenSSH evaluates the actual options
/// for a selected destination (including Match and ProxyJump) when it connects.
enum SSHConfig {
    static func valid(_ host: String) -> Bool {
        guard !host.isEmpty, host.utf8.count <= 255, host.first != "-" else { return false }
        return host.unicodeScalars.allSatisfy { CharacterSet.alphanumerics.contains($0) || "_.:-".unicodeScalars.contains($0) }
    }

    private static func tokens(_ line: Substring) -> [String] {
        var result: [String] = [], word = ""
        var quote: Character?
        var escape = false
        for c in line {
            if escape { word.append(c); escape = false; continue }
            if c == "\\" { escape = true; continue }
            if c == quote { quote = nil; continue }
            if quote == nil {
                if c == "#" { break }
                if c == "\"" || c == "'" { quote = c; continue }
                if c.isWhitespace || (c == "=" && (result.isEmpty || (result.count == 1 && word.isEmpty))) {
                    if !word.isEmpty { result.append(word); word = "" }
                    continue
                }
            }
            word.append(c)
        }
        if !word.isEmpty { result.append(word) }
        return result
    }

    static func aliases(config: URL) -> [String] {
        var scanned = Set<String>(), found = Set<String>(), names = [String]()
        let directory = config.deletingLastPathComponent()
        func visit(_ candidate: URL, depth: Int) {
            let url = candidate.resolvingSymlinksInPath()
            guard depth <= 16, scanned.count < 512,
                  scanned.insert(url.standardizedFileURL.path).inserted,
                  let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
                  values.isRegularFile == true, (values.fileSize ?? 0) <= 2_097_152,
                  let raw = try? String(contentsOf: url, encoding: .utf8) else { return }
            for line in raw.split(whereSeparator: \.isNewline) {
                let fields = tokens(line)
                switch fields.first?.lowercased() {
                case "host":
                    for name in fields.dropFirst() where valid(name) && found.insert(name.lowercased()).inserted {
                        names.append(name)
                    }
                case "include":
                    for rawPath in fields.dropFirst() where !rawPath.isEmpty {
                        let home = NSHomeDirectory()
                        let path = (rawPath.replacingOccurrences(of: "${HOME}", with: home)
                            .replacingOccurrences(of: "%d", with: home) as NSString).expandingTildeInPath
                        let pattern = path.hasPrefix("/") ? path : directory.appendingPathComponent(path).path
                        var matches = glob_t()
                        defer { globfree(&matches) }
                        guard glob(pattern, 0, nil, &matches) == 0 else { continue }
                        for i in 0..<matches.gl_pathc {
                            if let ptr = matches.gl_pathv[i] {
                                visit(URL(fileURLWithPath: String(cString: ptr)), depth: depth + 1)
                            }
                        }
                    }
                default: break
                }
            }
        }
        visit(config, depth: 0)
        return names
    }
}

/// Only the fixed messages and codes below may leave the SSH transport.
/// An empty agent, locked Keychain or rejected key cannot be inferred from a
/// bare "Permission denied", even if publickey was the only method offered.
enum SSHFailure: String {
    case hostKey, auth, authKeychain, authAgentEmpty, authAgent, authLimit, authIdentity
    case python, config, hostname, refused, timeout, ssh

    static func capture(_ bytes: ArraySlice<UInt8>, in buffer: inout Data) {
        // OpenSSH normally puts the final denial after any banner or warnings.
        let tail = bytes.suffix(16_384)
        buffer.removeFirst(max(0, buffer.count + tail.count - 16_384))
        buffer.append(contentsOf: tail)
    }

    static func classify(_ text: String, afterLogin: Bool = false) -> Self {
        let s = text.lowercased()
        // A valid probe response proves this session authenticated. An earlier
        // warning about an unused key must not suppress network reconnection.
        if afterLogin { return s.contains("timed out") ? .timeout : .ssh }
        if s.contains("host key verification failed") || s.contains("host identification has changed")
            || s.contains("strict checking") { return .hostKey }
        if s.contains("bad configuration") || s.contains("bad owner") || s.contains("unsupported option")
            || s.contains("bad permissions on") { return .config }
        if s.contains("python3:") || s.contains("python3 not found") || s.contains("syntaxerror")
            || s.contains("mf_requires_python") { return .python }
        if s.contains("could not resolve hostname") { return .hostname }
        if s.contains("connection refused") && !s.contains("error connecting to agent") { return .refused }
        if s.contains("timed out") { return .timeout }
        if s.contains("too many authentication failures") { return .authLimit }
        if s.contains("keychain is locked") || s.contains("keychain was locked")
            || s.contains("keychain locked") || s.contains("keychain: locked")
            || s.contains("user interaction is not allowed") || s.contains("errsecinteractionnotallowed")
            || s.contains("could not access the keychain") { return .authKeychain }
        if s.contains("agent refused operation") || s.contains("agent admitted failure to sign")
            || s.contains("communication with agent failed") || s.contains("error connecting to agent")
            || s.contains("could not open a connection to your authentication agent")
            || s.contains("ssh_get_authentication_socket:") { return .authAgent }
        if s.contains("unprotected private key file") || s.contains("no such identity:")
            || s.contains("incorrect passphrase supplied to decrypt private key")
            || s.split(whereSeparator: \.isNewline).contains(where: {
                ($0.contains("identity file ") && $0.contains(" not accessible")) ||
                ($0.contains("load key ") && $0.contains(": "))
            }) { return .authIdentity }
        if s.contains("agent contains no identities") || s.contains("agent has no identities")
            || s.contains("agent returned no identities") || s.contains("agent returned 0 keys")
            || s.contains("agent returned 0 identities") { return .authAgentEmpty }
        if s.contains("permission denied") || s.contains("authentication failed")
            || s.contains("no more authentication methods to try") { return .auth }
        if s.contains("bad permissions") { return .config }
        return .ssh
    }

    var authReason: String? { rawValue.hasPrefix("auth") ? rawValue : nil }

    var streamReason: String {
        switch self {
        case .hostname, .refused, .config: return "ssh"
        default: return rawValue
        }
    }

    var details: (String, Bool) {
        switch self {
        case .hostKey:
            return ("Untrusted or changed SSH host key. Verify the fingerprint with the administrator and connect manually in Terminal first.", false)
        case .auth:
            return ("SSH access denied. Check the account and login key. If using Keychain, unlock your Mac and login keychain. If using an SSH agent, check that it has the intended key.", false)
        case .authKeychain:
            return ("SSH reported a Keychain or interaction error. Unlock your Mac and login keychain, then retry.", false)
        case .authAgentEmpty:
            return ("The SSH agent reported no identities. If using the agent, load the intended key. Otherwise check the configured login key and Keychain.", false)
        case .authAgent:
            return ("SSH reported an agent or signing error. Check that the agent is available and can sign with the intended key.", false)
        case .authLimit:
            return ("SSH authentication attempts exceeded the server limit. Check which identities this alias offers and whether IdentitiesOnly is appropriate.", false)
        case .authIdentity:
            return ("SSH could not use a configured login key. Check IdentityFile, file permissions and how the key is unlocked.", false)
        case .python:
            return ("Check that Python 3.6+ can run in the non-interactive SSH environment.", false)
        case .config:
            return ("Check SSH configuration options and file permissions in Terminal.", false)
        case .hostname: return ("SSH hostname could not be resolved.", true)
        case .refused: return ("SSH connection refused.", true)
        case .timeout: return ("SSH connection timed out.", true)
        case .ssh: return ("SSH or remote collector stopped.", true)
        }
    }
}

/// Treat even trusted hosts' output as untrusted data. Never pass through a
/// host, demo flag, arbitrary extra fields or an unbounded line from stdout.
enum ProbeWire {
    typealias Object = [String: Any]
    static let prefix = Data("MF1 ".utf8)
    static let lineLimit = 1_048_576

    private static func number(_ value: Any?) -> NSNumber? {
        guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
              n.doubleValue.isFinite, abs(n.doubleValue) <= 9_007_199_254_740_991 else { return nil }
        return n
    }
    private static func integer(_ value: Any?) -> Int? {
        guard let n = number(value), n.doubleValue == Double(n.intValue), n.intValue >= 0 else { return nil }
        return n.intValue
    }
    private static func string(_ value: Any?) -> String? {
        guard let s = value as? String, !s.isEmpty else { return nil }
        return String(s.prefix(512)).components(separatedBy: .controlCharacters).joined(separator: " ")
    }
    // Never clip a model suffix or forward an extra cpuinfo field.
    private static let missingModels: Set<String> = [
        "na", "n/a", "[n/a]", "unknown", "unknown cpu", "none", "null", "not specified", "unspecified",
        "not available", "not supported", "[not supported]", "[not found]", "[unknown error]",
        "[insufficient permissions]", "[gpu is lost]", "to be filled by o.e.m.", "default string"
    ]
    private static func cpuModel(_ value: Any?) -> String? {
        guard let raw = value as? String, (1...160).contains(raw.unicodeScalars.count),
              raw.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil,
              !raw.contains(":"), !raw.contains("\u{FFFD}") else { return nil }
        let name = raw.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let lower = name.lowercased()
        guard !lower.contains("serial"), !lower.contains("uuid"),
              lower.components(separatedBy: " + ").allSatisfy({
                  $0.rangeOfCharacter(from: .letters) != nil && !missingModels.contains($0)
                    && !($0.hasPrefix("0x") && $0.dropFirst(2).allSatisfy(\.isHexDigit))
              }) else { return nil }
        return name
    }
    private static let pciAddress = try! NSRegularExpression(
        pattern: #"\A(?:0000)?[0-9a-fA-F]{4}:[0-9a-fA-F]{2}:[01][0-9a-fA-F]\.[0-7]\z"#)
    private static func bdf(_ value: Any?) -> String? {
        guard let s = value as? String, s.utf8.count == 12 || s.utf8.count == 16,
              pciAddress.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil else { return nil }
        return s.suffix(12).lowercased()
    }
    private static func locality(_ devices: [Object], gpus: inout [Object]) {
        let buses = devices.map { bdf($0["bus"]) }
        var counts = [String: Int](), uuids = [String: Int]()
        for bus in buses.compactMap({ $0 }) { counts[bus, default: 0] += 1 }
        for uuid in gpus.compactMap({ $0["uuid"] as? String }) { uuids[uuid, default: 0] += 1 }
        for (i, item) in devices.enumerated() {
            guard item["vendor"] as? String == "NVIDIA", let bus = buses[i], counts[bus] == 1 else { continue }
            if let uuid = gpus[i]["uuid"] as? String, uuids[uuid] != 1 { continue }
            if let raw = item["numa"] as? NSNumber, !CFNumberIsFloatType(raw),
               let node = integer(raw), node <= 65535,
               let source = item["numaSource"] as? String, source == "sysfs" || source == "topo" {
                gpus[i]["numa"] = node
                gpus[i]["numaSource"] = source
            }
            // Never trim malformed chains. An empty path means a confirmed
            // direct root-bus endpoint, not an absent or unreadable chain.
            guard let path = item["pciPath"] as? [String], path.count <= 16 else { continue }
            var seen = Set([bus.prefix(7)])
            guard path.allSatisfy({ parent in
                bdf(parent) == parent && parent.prefix(4) == bus.prefix(4)
                    && counts[parent] == nil && seen.insert(parent.prefix(7)).inserted
            }) else { continue }
            gpus[i]["pciPath"] = path
        }
    }
    private static func metrics(_ raw: Object, _ keys: [String]) -> Object {
        var result: Object = [:]
        for key in keys {
            result[key] = NSNull()
            guard let n = number(raw[key]), n.doubleValue >= 0 else { continue }
            switch key {
            case "cpu", "util", "memUtil": guard n.doubleValue <= 100 else { continue }
            case "memTotal", "diskTotal", "powerLimit", "cores": guard n.doubleValue > 0 else { continue }
            default: break
            }
            result[key] = n
        }
        for (used, total) in [("memUsed", "memTotal"), ("swapUsed", "swapTotal"), ("diskUsed", "diskTotal")] {
            if let value = result[used] as? NSNumber, let capacity = result[total] as? NSNumber,
               value.doubleValue > capacity.doubleValue { result[used] = NSNull() }
        }
        return result
    }

    static func sample(_ line: Data, host: String, interval: Int, now: Int, hints: Bool = true) -> Object? {
        guard line.count <= lineLimit, line.starts(with: prefix),
              let raw = try? JSONSerialization.jsonObject(with: line.dropFirst(prefix.count)) as? Object,
              let stamp = integer(raw["ts"]), let source = string(raw["source"]),
              let devices = raw["gpus"] as? [Object], devices.count <= 1024 else { return nil }
        var indices = Set<Int>(), gpus = [Object]()
        for item in devices {
            guard let id = integer(item["index"]), indices.insert(id).inserted,
                  let vendor = string(item["vendor"]), ["NVIDIA", "Ascend"].contains(vendor),
                  let name = string(item["name"]) else { return nil }
            var gpu = metrics(item, ["util","memUsed","memTotal","memUtil","temp","power","powerLimit","clock","memClock","rx","tx","nvRx","nvTx","ecc"])
            gpu["index"] = id
            gpu["name"] = name
            gpu["vendor"] = vendor
            for key in ["uuid", "bus", "pcie", "mig"] { gpu[key] = (string(item[key]) as Any?) ?? NSNull() }
            gpus.append(gpu)
        }
        locality(devices, gpus: &gpus)
        var sample: Object = [
            "host": host, "ts": now, "remoteTs": stamp, "interval": interval, "source": source,
            "user": (string(raw["user"]) as Any?) ?? NSNull(), "gpus": gpus,
            "processes": NSNull(), "system": NSNull()
        ]
        sample["note"] = string(raw["note"])
        if !gpus.isEmpty, let processes = raw["processes"] as? [Object], processes.count <= 4096 {
            var accepted = [Object]()
            for record in processes {
                guard let pid = integer(record["pid"]), pid > 0,
                      let gpu = integer(record["gpu"]), indices.contains(gpu),
                      let name = string(record["name"]) else { break }
                var process = metrics(record, ["memory","elapsed"])
                process["pid"] = pid
                process["gpu"] = gpu
                process["name"] = name
                for key in ["user", "command"] { process[key] = (string(record[key]) as Any?) ?? NSNull() }
                process["framework"] = NSNull()
                if let hint = record["framework"] as? String, hint == "pytorch" || hint == "pytorch-autograd" {
                    process["framework"] = hint
                }
                process["observation"] = JobObservation.clean(record["observation"], remote: stamp, hints: hints, elapsed: (process["elapsed"] as? NSNumber)?.doubleValue)
                accepted.append(process)
            }
            // Incomplete data must never masquerade as "no processes".
            if accepted.count == processes.count { sample["processes"] = accepted }
        }
        sample["links"] = ((raw["links"] as? [Object]) ?? []).prefix(8192).compactMap { item -> Object? in
            guard let a = integer(item["from"]), let b = integer(item["to"]), a != b,
                  indices.contains(a), indices.contains(b), let kind = string(item["kind"]) else { return nil }
            var link = metrics(item, ["forward", "reverse"])
            link["from"] = a
            link["to"] = b
            link["kind"] = kind
            return link
        }
        if let stats = raw["system"] as? Object {
            var system = metrics(stats, ["cpu","cores","memUsed","memTotal","swapUsed","swapTotal","diskUsed","diskTotal","read","write","netRx","netTx","load","uptime"])
            system["cpuModel"] = cpuModel(stats["cpuModel"])
            if let measured = integer(stats["ts"]) { system["ts"] = now - max(0, stamp - measured) }
            sample["system"] = system
        }
        return sample
    }
}

/// Reject duplicated, out-of-order and queued stale samples without requiring
/// the host clock to agree with the Mac. Reset on each new transport.
struct ProbeClock {
    private var minimumOffset: Int?
    private var latest: Int?

    mutating func accepts(remote: Int, now: Int, interval: Int) -> Bool {
        if let latest, remote <= latest { return false }
        let offset = now - remote
        let baseline = min(minimumOffset ?? offset, offset)
        guard offset - baseline <= max(3000, interval * 1500) else { return false }
        latest = remote
        minimumOffset = baseline
        return true
    }
}

final class Collector {
    typealias Object = [String: Any]
    private final class Session {
        let host: String, interval: Int, hints: Bool
        var attempt = 0
        var process: Process?
        var stdin: FileHandle?
        var writer: DispatchSourceWrite?
        var scriptOffset = 0
        var readers: [DispatchSourceRead] = []
        var stdout = Data(), stderr = Data()
        var ends = 0
        var clock = ProbeClock()
        var validFrames = 0
        var online = false
        var deadline = DispatchTime.now()
        init(_ host: String, _ interval: Int, _ hints: Bool) {
            self.host = host
            self.interval = interval
            self.hints = hints
        }
        func close() {
            for reader in readers { reader.cancel() }
            readers.removeAll()
            ends = 0
            clock = ProbeClock()
            validFrames = 0
            stdout.removeAll()
            stderr.removeAll()
            writer?.cancel()
            writer = nil
            scriptOffset = 0
            try? stdin?.close()
            stdin = nil
            if let proc = process, proc.isRunning { proc.terminate() }
            process = nil
            online = false
        }
    }

    private let emit: (Object) -> Void
    private let queue = DispatchQueue(label: "MikuFlux.collector")
    private let config: URL, ssh: URL, probe: URL
    private var sessions: [String: Session] = [:]
    private var watchdog: DispatchSourceTimer?
    private let queueKey = DispatchSpecificKey<Bool>()

    init(config: URL = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".ssh/config"),
         ssh: URL = URL(fileURLWithPath: "/usr/bin/ssh"),
         probe: URL = (Bundle.main.resourceURL ?? Bundle.main.bundleURL).appendingPathComponent("probe.py"),
         emit: @escaping (Object) -> Void) {
        self.config = config
        self.ssh = ssh
        self.probe = probe
        self.emit = emit
        queue.setSpecific(key: queueKey, value: true)
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 1, repeating: 1, leeway: .milliseconds(100))
        timer.setEventHandler { [weak self] in self?.checkTimeouts() }
        timer.resume()
        watchdog = timer
    }

    deinit {
        watchdog?.cancel()
        for session in sessions.values { session.close() }
    }

    func aliases() -> [String] { SSHConfig.aliases(config: config) }

    func connect(_ host: String, interval: Int, hints: Bool = true) {
        queue.async { [weak self] in
            guard let self = self else { return }
            self.sessions.removeValue(forKey: host)?.close()
            guard [1, 2, 5, 10].contains(interval), SSHConfig.valid(host) else {
                self.status(host, "error", "Select a concrete Host alias in ~/.ssh/config and a valid interval.")
                return
            }
            let session = Session(host, interval, hints)
            self.sessions[host] = session
            self.start(session)
        }
    }

    func disconnect(_ host: String) {
        queue.async { [weak self] in
            self?.sessions.removeValue(forKey: host)?.close()
            self?.status(host, "offline")
        }
    }

    func stopAll() {
        let stop = {
            for session in self.sessions.values { session.close() }
            self.sessions.removeAll()
        }
        if DispatchQueue.getSpecific(key: queueKey) == true { stop() } else { queue.sync(execute: stop) }
    }

    private func status(_ host: String, _ state: String, _ error: String? = nil, retrying: Bool = false,
                        reason: String? = nil) {
        var event: Object = ["type":"status", "host":host, "status":state]
        event["error"] = error
        event["reason"] = reason
        event["retrying"] = retrying
        emit(event)
    }

    private func checkTimeouts() {
        for session in sessions.values where session.process != nil && session.deadline < .now() {
            fail(session, "SSH timed out or samples stopped.", retry: true)
        }
    }

    private func fail(_ session: Session, _ message: String, retry: Bool, reason: String? = nil) {
        session.close()
        let host = session.host
        guard retry else {
            sessions.removeValue(forKey: host)
            status(host, "error", message, reason: reason)
            return
        }
        let seconds = min(60, 1 << min(session.attempt, 6))
        session.attempt += 1
        status(host, "error", "\(message) Retrying in \(seconds)s.", retrying: true)
        queue.asyncAfter(deadline: .now() + .seconds(seconds)) { [weak self, weak session] in
            guard let self = self, let session = session, self.sessions[host] === session else { return }
            self.start(session)
        }
    }

    static func failure(_ text: String) -> (String, Bool) {
        SSHFailure.classify(text).details
    }

    static func arguments(_ host: String, _ interval: Int, _ bytes: Int) -> [String] {
        // Neither aliases nor arbitrary user-supplied strings are interpolated
        // into shell commands. Only the bounded interval and script length.
        let command = "python3 -I -B -u -c 'import sys;exec(sys.stdin.buffer.read(\(bytes)))' \(interval)"
        // Apple's system SSH can unlock an existing encrypted identity from the
        // user's Keychain even when no identities are currently in ssh-agent.
        return ["-T", "-oBatchMode=yes", "-oUseKeychain=yes", "-oStrictHostKeyChecking=yes", "-oUpdateHostKeys=no",
                "-oClearAllForwardings=yes", "-oForwardAgent=no", "-oForwardX11=no",
                "-oPermitLocalCommand=no", "-oRemoteCommand=none", "-oControlMaster=no", "-oControlPath=none",
                "-oStdinNull=no", "-oForkAfterAuthentication=no",
                "-oConnectTimeout=10", "-oServerAliveInterval=5", "-oServerAliveCountMax=2",
                "--", host, command]
    }

    private func start(_ session: Session) {
        let host = session.host
        guard aliases().contains(host) else {
            return fail(session, "Select a concrete Host alias in ~/.ssh/config.", retry: false)
        }
        guard let body = try? Data(contentsOf: probe), !body.isEmpty else {
            return fail(session, "Missing bundled probe.py. Rebuild MikuFlux.", retry: false)
        }
        // The only change to the fixed probe is this local on/off setting.
        let script = session.hints ? body : Data("MF_JOB_HINTS = False\n".utf8) + body
        let proc = Process(), stdin = Pipe(), stdout = Pipe(), stderr = Pipe()
        proc.executableURL = ssh
        proc.arguments = Self.arguments(host, session.interval, script.count)
        proc.standardInput = stdin
        proc.standardOutput = stdout
        proc.standardError = stderr
        session.process = proc
        session.stdin = stdin.fileHandleForWriting
        session.deadline = .now() + .seconds(30)
        status(host, "connecting")
        do { try proc.run() }
        catch { return fail(session, "Cannot start system OpenSSH.", retry: false) }

        write(script, to: stdin.fileHandleForWriting, session, proc)
        observe(stdout.fileHandleForReading, session, proc, isError: false)
        observe(stderr.fileHandleForReading, session, proc, isError: true)
    }

    private func write(_ script: Data, to handle: FileHandle, _ session: Session, _ proc: Process) {
        let fd = handle.fileDescriptor
        _ = fcntl(fd, F_SETNOSIGPIPE, 1)
        _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
        let writer = DispatchSource.makeWriteSource(fileDescriptor: fd, queue: queue)
        session.writer = writer
        writer.setEventHandler { [weak session, weak proc] in
            guard let session, let proc, session.process === proc else { return }
            let offset = session.scriptOffset
            let n = script.withUnsafeBytes {
                Darwin.write(fd, $0.baseAddress?.advanced(by: offset), $0.count - offset)
            }
            if n < 0 && (errno == EAGAIN || errno == EINTR) { return }
            session.scriptOffset += max(0, n)
            if n <= 0 || session.scriptOffset == script.count {
                // Keep stdin open after sending. EOF tells the probe to stop.
                session.writer?.cancel()
                session.writer = nil
            }
        }
        writer.resume()
    }

    // One bounded read per event, on the state queue. No blocked reader
    // threads per host, and EOF cannot race an asynchronous termination handler.
    private func observe(_ handle: FileHandle, _ session: Session, _ proc: Process, isError: Bool) {
        let fd = handle.fileDescriptor
        _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
        let reader = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
        let slot = session.readers.count
        session.readers.append(reader)
        reader.setCancelHandler { try? handle.close() }
        reader.setEventHandler { [weak self, weak session, weak proc] in
            guard let self, let session, let proc, session.process === proc else { return }
            var chunk = [UInt8](repeating: 0, count: 65536)
            let count = chunk.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
            if count < 0 && (errno == EAGAIN || errno == EINTR) { return }
            if count <= 0 {
                session.readers[slot].cancel()
                session.ends += 1
                if session.ends == 2 {
                    let issue = SSHFailure.classify(String(decoding: session.stderr, as: UTF8.self),
                                                    afterLogin: session.validFrames > 0)
                    let (message, retry) = issue.details
                    self.fail(session, message, retry: retry, reason: issue.authReason)
                }
                return
            }
            if isError {
                SSHFailure.capture(chunk.prefix(count), in: &session.stderr)
            } else {
                session.stdout.append(contentsOf: chunk.prefix(count))
                self.drain(session)
            }
        }
        reader.resume()
    }

    private func drain(_ session: Session) {
        while let end = session.stdout.firstIndex(of: 10) {
            let line = Data(session.stdout[..<end])
            session.stdout.removeSubrange(...end)
            let now = Int(Date().timeIntervalSince1970 * 1000)
            if let frame = ProbeWire.sample(line, host: session.host, interval: session.interval, now: now, hints: session.hints),
               let remote = frame["remoteTs"] as? Int,
               session.clock.accepts(remote: remote, now: now, interval: session.interval) {
                session.deadline = .now() + .seconds(max(8, session.interval * 2 + 4))
                session.validFrames += 1
                if session.validFrames >= 3 { session.attempt = 0 }
                if !session.online {
                    session.stderr.removeAll()
                    session.online = true
                    status(session.host, "online")
                }
                emit(["type": "sample", "sample": frame])
            }
        }
        if session.stdout.count > ProbeWire.lineLimit {
            fail(session, "SSH sample exceeded the size limit.", retry: false)
        }
    }
}
