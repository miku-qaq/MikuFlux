import Foundation
import Darwin

/// Revalidate the remote reader's output before passing anything to WebKit.
/// Hosts, request identifiers, error text and arbitrary metadata never come
/// from the wire. Keep these limits in sync with trace_stream.py.
enum TraceWire {
    typealias Object = [String: Any]
    static let prefix = Data("MFT1 ".utf8)
    static let lineLimit = 132 * 1024
    static let maxEvents = 256
    private static let labels = ["rank", "device", "stream", "step", "layer", "module",
                                 "expert", "peer", "group", "parallel", "microbatch", "run"]

    private static func number(_ value: Any?) -> Double? {
        guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
              n.doubleValue.isFinite, abs(n.doubleValue) <= 9_007_199_254_740_991 else { return nil }
        return n.doubleValue
    }

    private static func integer(_ value: Any?) -> Int? {
        guard let n = number(value), n >= 0, n == n.rounded() else { return nil }
        return Int(n)
    }

    private static func label(_ value: Any?, max: Int = 128) -> String? {
        guard let text = value as? String, text.unicodeScalars.count <= max,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !text.unicodeScalars.contains(where: { $0.value < 32 || (127...159).contains($0.value) })
        else { return nil }
        return text
    }

    private static func identifier(_ value: Any?) -> Any? {
        if let n = integer(value) { return n }
        return label(value)
    }

    private static func span(_ raw: Object) -> Object? {
        guard raw["ph"] as? String == "X", let name = label(raw["name"], max: 256),
              let ts = number(raw["ts"]), let dur = number(raw["dur"]),
              ts >= 946_684_800_000_000, ts + dur > ts, ts + dur < 4_102_444_800_000_000
        else { return nil }
        var item: Object = ["ph": "X", "name": name, "ts": ts, "dur": dur]
        item["cat"] = label(raw["cat"])
        for key in ["pid", "tid", "run"] { item[key] = identifier(raw[key]) }
        if let args = raw["args"] as? Object {
            var kept: Object = [:]
            for key in labels { kept[key] = identifier(args[key]) }
            kept["tokens"] = integer(args["tokens"])
            kept["loss"] = number(args["loss"])
            if !kept.isEmpty { item["args"] = kept }
        }
        return item
    }

    static func frame(_ line: Data) -> Object? {
        guard line.count <= lineLimit, line.starts(with: prefix),
              let raw = try? JSONSerialization.jsonObject(with: line.dropFirst(prefix.count)) as? Object,
              let status = raw["status"] as? String else { return nil }
        var frame: Object = ["status": status]
        let reason = raw["reason"] as? String
        switch status {
        case "waiting":
            guard let reason, ["missing", "removed", "empty"].contains(reason) else { return nil }
        case "reset":
            guard let reason, ["rotated", "truncated", "overflow"].contains(reason) else { return nil }
        case "error":
            guard let reason, ["unsafe", "permission", "io", "python"].contains(reason) else { return nil }
        case "live":
            if let reason, !["oversize", "limited", "invalid"].contains(reason) { return nil }
            guard let dropped = integer(raw["dropped"] ?? 0), dropped <= 262_145,
                  let entries = (raw["events"] ?? []) as? [Any] else { return nil }
            if entries.count > maxEvents { return ["status": "error", "reason": "limited"] }
            let events = entries.compactMap { ($0 as? Object).flatMap(span) }
            if !events.isEmpty { frame["events"] = events }
            let skipped = dropped + entries.count - events.count
            if skipped > 0 {
                frame["dropped"] = skipped
                frame["reason"] = reason ?? "invalid"
            }
            return frame
        default: return nil
        }
        frame["reason"] = reason
        return frame
    }
}

/// At most one explicit subscription. Never connects on launch or retries
/// transport failures automatically. All process state lives on one queue.
final class TraceStream {
    typealias Object = [String: Any]
    private final class Session {
        let host: String, id: Int
        let process = Process()
        let input = Pipe(), output = Pipe(), errors = Pipe()
        let timer: DispatchSourceTimer
        let pending = DispatchSemaphore(value: 8)
        var writer: DispatchSourceWrite?
        var readers: [DispatchSourceRead] = []
        var buffer = Data(), stderr = Data()
        var ends = 0
        var window = DispatchTime.now()
        var bytes = 0, frames = 0, lines = 0
        var lastStatus = "", lastReason: String?

        init(host: String, id: Int, queue: DispatchQueue) {
            self.host = host
            self.id = id
            timer = DispatchSource.makeTimerSource(queue: queue)
            timer.resume()
        }

        func close() {
            timer.cancel()
            writer?.cancel()
            for reader in readers { reader.cancel() }
            try? input.fileHandleForWriting.close()
            if process.isRunning {
                process.terminate()
                DispatchQueue.global().asyncAfter(deadline: .now() + 1) { [process] in
                    if process.isRunning { _ = kill(process.processIdentifier, SIGKILL) }
                }
            }
        }
    }

    private let queue = DispatchQueue(label: "MikuFlux.traceStream", qos: .utility)
    private let config: URL, ssh: URL, probe: URL
    private let initialTimeout: DispatchTimeInterval, heartbeatTimeout: DispatchTimeInterval
    private let emit: (Object) -> Void
    private var current: Session?

    init(probe: URL,
         config: URL = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".ssh/config"),
         ssh: URL = URL(fileURLWithPath: "/usr/bin/ssh"),
         initialTimeout: DispatchTimeInterval = .seconds(25),
         heartbeatTimeout: DispatchTimeInterval = .seconds(8),
         emit: @escaping (Object) -> Void) {
        self.config = config
        self.ssh = ssh
        self.probe = probe
        self.initialTimeout = initialTimeout
        self.heartbeatTimeout = heartbeatTimeout
        self.emit = emit
    }

    deinit { current?.close() }

    func start(host: String, id: Int) {
        queue.async { [weak self] in
            guard let self else { return }
            self.finish("stopped")
            let session = Session(host: host, id: id, queue: self.queue)
            self.current = session
            self.launch(session)
        }
    }

    func stop() {
        queue.sync { finish("stopped") }
    }

    private func send(_ session: Session, _ fields: Object, final: Bool = false) {
        guard final || session.pending.wait(timeout: .now()) == .success else {
            return finish("error", "limited")
        }
        var event = fields
        event["type"] = "traceStream"
        event["host"] = session.host
        event["id"] = session.id
        DispatchQueue.main.async { [event, emit, pending = session.pending] in
            if !final { pending.signal() }
            emit(event)
        }
    }

    private func finish(_ status: String, _ reason: String? = nil) {
        guard let session = current else { return }
        current = nil
        session.close()
        var fields: Object = ["status": status]
        fields["reason"] = reason
        send(session, fields, final: true)
    }

    private func launch(_ session: Session) {
        guard SSHConfig.valid(session.host), SSHConfig.aliases(config: config).contains(session.host)
        else { return finish("error", "alias") }
        guard let script = try? Data(contentsOf: probe), !script.isEmpty, script.count <= 256 * 1024
        else { return finish("error", "probe") }
        let process = session.process
        process.executableURL = ssh
        // Reuse all Collector options, the fixed interpreter bootstrap and
        // one-second interval. The command accepts no path or user code.
        process.arguments = Collector.arguments(session.host, 1, script.count)
        process.standardInput = session.input
        process.standardOutput = session.output
        process.standardError = session.errors
        send(session, ["status": "connecting"])
        do { try process.run() } catch { return finish("error", "ssh") }
        session.timer.setEventHandler { [weak self, weak session] in
            guard let self, let session, self.current === session else { return }
            self.finish("error", "timeout")
        }
        session.timer.schedule(deadline: .now() + initialTimeout)
        write(script, session)
        read(session.output.fileHandleForReading, session, error: false)
        read(session.errors.fileHandleForReading, session, error: true)
    }

    private func write(_ script: Data, _ session: Session) {
        let fd = session.input.fileHandleForWriting.fileDescriptor
        _ = fcntl(fd, F_SETNOSIGPIPE, 1)
        _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
        let writer = DispatchSource.makeWriteSource(fileDescriptor: fd, queue: queue)
        session.writer = writer
        var offset = 0
        writer.setEventHandler { [weak self, weak session] in
            guard let self, let session, self.current === session else { return }
            let n = script.withUnsafeBytes {
                Darwin.write(fd, $0.baseAddress?.advanced(by: offset), $0.count - offset)
            }
            if n < 0 && (errno == EAGAIN || errno == EINTR) { return }
            offset += max(0, n)
            if n <= 0 || offset == script.count {
                // Leave stdin open. Closing it signals the remote reader to stop.
                session.writer?.cancel()
                session.writer = nil
            }
        }
        writer.resume()
    }

    private func read(_ handle: FileHandle, _ session: Session, error: Bool) {
        let fd = handle.fileDescriptor
        _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
        let reader = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
        let slot = session.readers.count
        session.readers.append(reader)
        reader.setCancelHandler { try? handle.close() }
        reader.setEventHandler { [weak self, weak session] in
            guard let self, let session, self.current === session else { return }
            var data = [UInt8](repeating: 0, count: 65536)
            let count = data.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
            if count < 0 && (errno == EAGAIN || errno == EINTR) { return }
            if count <= 0 {
                session.readers[slot].cancel()
                session.ends += 1
                if session.ends == 2 { self.finish("error", Self.failure(session.stderr)) }
                return
            }
            if DispatchTime.now() >= session.window + .seconds(1) {
                session.window = .now()
                session.bytes = 0
                session.frames = 0
                session.lines = 0
            }
            session.bytes += count
            guard session.bytes <= 512 * 1024 else { return self.finish("error", "limited") }
            if error {
                session.stderr.append(contentsOf: data.prefix(min(count, 16_384 - session.stderr.count)))
            } else {
                session.buffer.append(contentsOf: data.prefix(count))
                self.drain(session)
            }
        }
        reader.resume()
    }

    private func drain(_ session: Session) {
        while current === session, let end = session.buffer.firstIndex(of: 10) {
            session.lines += 1
            guard session.lines <= 64 else { return finish("error", "limited") }
            let line = Data(session.buffer[..<end])
            session.buffer.removeSubrange(...end)
            guard line.count <= TraceWire.lineLimit else { return finish("error", "oversize") }
            guard line.starts(with: TraceWire.prefix) else { continue } // SSH banner
            session.frames += 1
            guard session.frames <= 8 else { return finish("error", "limited") }
            guard let frame = TraceWire.frame(line), let status = frame["status"] as? String
            else { return finish("error", "protocol") }
            let reason = frame["reason"] as? String
            if status == "error" { return finish("error", reason) }
            session.timer.schedule(deadline: .now() + heartbeatTimeout)
            // Idle heartbeats keep SSH healthy without waking WebKit every second.
            if status != session.lastStatus || status == "reset" ||
                (status == "waiting" && reason != session.lastReason) ||
                frame["events"] != nil || frame["dropped"] != nil {
                send(session, frame)
            }
            session.lastStatus = status
            session.lastReason = reason
        }
        if session.buffer.count > TraceWire.lineLimit { finish("error", "oversize") }
    }

    private static func failure(_ data: Data) -> String {
        let text = String(decoding: data, as: UTF8.self).lowercased()
        if text.contains("host key verification failed") || text.contains("host identification has changed")
            || text.contains("strict checking") { return "hostKey" }
        if text.contains("permission denied") || text.contains("authentication failed")
            || text.contains("too many authentication failures") { return "auth" }
        if text.contains("python3:") || text.contains("python3 not found") || text.contains("syntaxerror") {
            return "python"
        }
        if text.contains("timed out") { return "timeout" }
        return "ssh"
    }
}
