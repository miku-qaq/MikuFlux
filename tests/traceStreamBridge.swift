// This test executable doubles as the ONLY SSH substitute. No network.
import Darwin
import Foundation

private typealias Object = [String: Any]

private func expect(_ value: @autoclosure () -> Bool, line: Int = #line) {
    if !value() {
        fputs("traceStream test failed at line \(line)\n", stderr)
        exit(1)
    }
}

private final class Log {
    var events = [Object]()

    func append(_ event: Object) {
        expect(Thread.isMainThread)
        expect(event["type"] as? String == "traceStream")
        expect(JSONSerialization.isValidJSONObject(event))
        events.append(event)
    }

    @discardableResult
    func next(_ id: Int, _ status: String, _ reason: String? = nil, line: Int = #line) -> Object {
        let end = Date().addingTimeInterval(5)
        while events.isEmpty && Date() < end {
            _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.02))
        }
        expect(!events.isEmpty, line: line)
        let e = events.removeFirst()
        expect(e["id"] as? Int == id && e["status"] as? String == status, line: line)
        expect(e["reason"] as? String == reason, line: line)
        return e
    }
}

@main struct StreamTests {
    static let script = URL(fileURLWithPath: "native/trace_stream.py")
    static let span = #"{"ph":"X","ts":1790000000000000,"dur":12.25,"name":"Forward","cat":"cpu_op","pid":0,"tid":"worker","run":"test","secret":"hidden","args":{"step":2,"run":0,"loss":0.25,"rank":0,"module":"MLP","tokens":9,"argv":"hidden"}}"#

    static func fakeSSH(_ root: URL) throws -> Never {
        let args = Array(CommandLine.arguments.dropFirst())
        let host = args[args.count - 2]
        let bytes = try Data(contentsOf: script).count
        expect(args == Collector.arguments(host, 1, bytes))
        try "\(getpid())".write(to: root.appendingPathComponent("child"), atomically: false, encoding: .utf8)
        switch host {
        case "fixture":
            // Local shell runs the exact fixed -I -B -u stdin bootstrap.
            setenv("HOME", root.path, 1)
            let argv = ["sh", "-c", "exec " + args.last!].map { strdup($0) } + [nil]
            execv("/bin/sh", argv)
            exit(2)
        case "key": fputs("Host key verification failed. hidden-value\n", stderr)
        case "auth": fputs("Permission denied (publickey). hidden-value\n", stderr)
        case "python": fputs("python3: command not found\n", stderr)
        case "bad": print(#"MFT1 {"status":"reset","reason":"hidden-value"}"#)
        case "oversize":
            FileHandle.standardOutput.write(Data(repeating: 65, count: TraceWire.lineLimit + 1))
        case "spam":
            for _ in 0..<12 { print(#"MFT1 {"status":"live"}"#) }
        case "idle":
            print("banner")
            print(#"MFT1 {"status":"waiting","reason":"empty"}"#)
            print(#"MFT1 {"status":"waiting","reason":"empty"}"#)
            fflush(stdout)
            sleep(15)
        case "silent":
            signal(SIGTERM, SIG_IGN)
            sleep(15)
        default: break
        }
        exit(255)
    }

    static func main() throws {
        let root = URL(fileURLWithPath: ProcessInfo.processInfo.environment["TRACE_FIXTURE"]!, isDirectory: true)
        if CommandLine.arguments.dropFirst().first == "-T" { try fakeSSH(root) }
        let config = root.appendingPathComponent("config")
        let fake = URL(fileURLWithPath: CommandLine.arguments[0])
        let child = root.appendingPathComponent("child")
        let source = root.appendingPathComponent(".local/share/mikuflux/events.jsonl")
        let fm = FileManager.default
        try fm.createDirectory(at: source.deletingLastPathComponent(), withIntermediateDirectories: true)
        try "Host fixture key auth python bad oversize spam idle silent closed\n".write(
            to: config, atomically: false, encoding: .utf8)
        let log = Log()
        let stream = TraceStream(probe: script, config: config, ssh: fake,
                                 initialTimeout: .milliseconds(900), heartbeatTimeout: .seconds(2), emit: log.append)
        defer { stream.stop() }

        let bad = [
            span.replacingOccurrences(of: "1790000000000000", with: "1790000000000"),
            span.replacingOccurrences(of: "12.25", with: "true"),
            span.replacingOccurrences(of: "12.25", with: "-1"),
            span.replacingOccurrences(of: "12.25", with: "0.001"),
            span.replacingOccurrences(of: "Forward", with: String(repeating: "x", count: 257)),
            span.replacingOccurrences(of: #""X""#, with: #""B""#),
            "[]", "null"
        ]
        let body = ([span] + bad).joined(separator: ",")
        let wire = Data(#"MFT1 {"status":"live","host":"spoof","id":9,"events":[\#(body)]}"#.utf8)
        let frame = TraceWire.frame(wire)!
        expect(frame["host"] == nil && frame["id"] == nil && frame["reason"] as? String == "invalid")
        let events = frame["events"] as! [Object]
        expect(events.count == 1 && frame["dropped"] as? Int == bad.count)
        let args = events[0]["args"] as! Object
        expect(args["argv"] == nil && events[0]["secret"] == nil && events[0]["run"] as? String == "test")
        expect(args["loss"] as? Double == 0.25 && args["run"] as? Int == 0 && args["tokens"] as? Int == 9)
        expect(events[0]["dur"] as? Double == 12.25 && events[0]["pid"] as? Int == 0)
        let huge = Array(repeating: "{}", count: 257).joined(separator: ",")
        let limit = TraceWire.frame(Data(#"MFT1 {"status":"live","events":[\#(huge)]}"#.utf8))
        expect(limit?["reason"] as? String == "limited")
        expect(TraceWire.frame(Data(#"MFT1 {"status":"waiting","reason":"private"}"#.utf8)) == nil)
        print("✓ Wire allow-list, timestamps, scalars, limits and request pinning")

        stream.start(host: "-oProxyCommand", id: 1)
        log.next(1, "error", "alias")
        stream.start(host: "not-listed", id: 2)
        log.next(2, "error", "alias")
        let missing = TraceStream(probe: child, config: config, ssh: fake, emit: log.append)
        missing.start(host: "fixture", id: 3)
        log.next(3, "error", "probe")
        expect(!fm.fileExists(atPath: child.path))
        print("✓ No automatic launch, invalid and unlisted aliases refused before launch")

        stream.start(host: "fixture", id: 4)
        log.next(4, "connecting")
        log.next(4, "waiting", "missing")
        let pid = Int32(try String(contentsOf: child, encoding: .utf8))!
        let lines = span + "\n" + span + "\ninvalid\n"
        try lines.write(to: source, atomically: false, encoding: .utf8)
        let batch = log.next(4, "live", "invalid")
        expect(batch["host"] as? String == "fixture" && batch["dropped"] as? Int == 1)
        expect((batch["events"] as? [Object])?.count == 2)
        try (span + "\n").write(to: source, atomically: true, encoding: .utf8)
        log.next(4, "reset", "rotated")
        log.next(4, "live")
        try fm.removeItem(at: source)
        log.next(4, "waiting", "removed")
        stream.start(host: "fixture", id: 5)
        log.next(4, "stopped")
        log.next(5, "connecting")
        log.next(5, "waiting", "missing")
        stream.stop()
        stream.stop()
        log.next(5, "stopped")
        expect(kill(pid, 0) == -1 && errno == ESRCH)
        print("✓ Local SSH substitute, exact bootstrap, batched events, rotation, disappearance, replacement and stop")

        for (host, reason) in [("key", "hostKey"), ("auth", "auth"), ("python", "python"),
                               ("bad", "protocol"), ("oversize", "oversize"), ("spam", "limited"),
                               ("closed", "ssh")] {
            stream.start(host: host, id: 6)
            log.next(6, "connecting")
            if host == "spam" { log.next(6, "live") }
            let error = log.next(6, "error", reason)
            expect(error.count == 5 && error["host"] as? String == host)
        }
        print("✓ SSH failures are redacted, wire violations and excessive output terminate")
        stream.start(host: "idle", id: 7)
        log.next(7, "connecting")
        log.next(7, "waiting", "empty")
        log.next(7, "error", "timeout")
        stream.start(host: "silent", id: 8)
        log.next(8, "connecting")
        log.next(8, "error", "timeout")
        let stubborn = Int32(try String(contentsOf: child, encoding: .utf8))!
        let deadline = Date().addingTimeInterval(2)
        while kill(stubborn, 0) == 0 && Date() < deadline {
            _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.02))
        }
        expect(kill(stubborn, 0) == -1 && errno == ESRCH)
        print("✓ Initial and heartbeat timeouts, duplicate heartbeat suppression and stubborn process cleanup")

        // Optional integration test. The reader is already running when the
        // two training processes start. Never use the user's real log or SSH.
        if ProcessInfo.processInfo.environment["MF_RUN_GLOO"] == "1" {
            stream.start(host: "fixture", id: 9)
            log.next(9, "connecting")
            log.next(9, "waiting", "missing")
            let job = Process()
            job.executableURL = URL(fileURLWithPath: "/usr/bin/env")
            job.arguments = ["python3", "-B", "-c", """
                import sys
                sys.path.insert(0, 'scripts')
                from profile_moe import mp, worker, RANKS
                mp.spawn(worker, args=(sys.argv[1],), nprocs=RANKS, join=True)
                """, source.deletingLastPathComponent().path]
            try job.run()
            defer { if job.isRunning { job.terminate() } }
            var records = [Object]()
            let end = Date().addingTimeInterval(60)
            while (job.isRunning || records.count < 168) && Date() < end {
                _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05))
                for msg in log.events {
                    expect(msg["id"] as? Int == 9 && msg["dropped"] == nil)
                    if msg["reason"] as? String == "empty" { continue }
                    expect(msg["status"] as? String == "live")
                    records += msg["events"] as? [Object] ?? []
                }
                log.events.removeAll()
                if !job.isRunning && job.terminationStatus != 0 { break }
            }
            stream.stop()
            expect(!job.isRunning && job.terminationStatus == 0)
            expect(records.count == 168 && records.allSatisfy { $0["node"] == nil })
            for rank in ["0", "1"] {
                for step in 0...3 {
                    let group = records.filter {
                        let meta = $0["args"] as? Object
                        return meta?["rank"] as? String == rank && meta?["step"] as? Int == step
                    }
                    expect(group.count == 21)
                    let dispatch = group.filter { $0["name"] as? String == "MoE Dispatch" }
                    expect(dispatch.count == 4)
                    let tokens = dispatch.compactMap { ($0["args"] as? Object)?["tokens"] as? Int }
                    expect(tokens.reduce(0, +) == 64)
                }
            }
            print("✓ Two live Gloo ranks through Python and Swift, 168 intervals including warm-up")
        }
    }
}
