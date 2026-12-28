import Foundation
import SQLite3

private typealias Row = [String: Any]
private struct TestFailure: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

private func check(_ condition: Bool, _ message: String) throws {
    if !condition { throw TestFailure(message) }
}

private let epoch = 1_800_000_000_000
private let hour = 3_600_000
private let secret = "private-test-argument-ad89f70"
private let demoSource = "simulated-source-b9e063f"

private func sample(_ ts: Int, host: String = "a", source: String = "NVML") -> Row {
    ["host": host, "ts": ts, "remoteTs": ts, "interval": 1, "source": source,
     "gpus": [["index": 0, "name": "example", "util": 0, "temp": NSNull()] as Row],
     "processes": [
        ["gpu": 0, "pid": 42, "user": "tester", "name": "train", "memory": 100,
         "command": "/usr/bin/train --parameter " + secret,
         "observation": ["started": 123, "scope": "owner", "layers":32, "sm":0, "smAt":ts, "smSource":"nvml", "log":secret] as Row] as Row,
        ["gpu": 0, "pid": 43, "user": "tester", "name": "worker", "memory": NSNull(),
         "command": "/usr/bin/worker " + secret,
         "observation": ["started": 124, "scope": "other", "family":"GPT", "layers":12, "args":secret] as Row] as Row
     ], "links": [], "system": NSNull()]
}

private func rows(_ db: Store, _ host: String = "a", from: Int = 0, to: Int = Int.max) throws -> [Row] {
    var items = [String]()
    try db.read(host: host, start: from, end: to) { items.append(contentsOf: $0); return true }
    return try items.map { text in
        guard let value = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? Row
        else { throw TestFailure("History record is not a JSON object") }
        return value
    }
}

private func timestamps(_ db: Store, _ host: String = "a") throws -> [Int] {
    try rows(db, host).compactMap { $0["ts"] as? Int }
}

private func occupied(_ file: URL) throws -> Int {
    var handle: OpaquePointer?
    defer { sqlite3_close(handle) }
    try check(sqlite3_open_v2(file.path, &handle, SQLITE_OPEN_READONLY, nil) == SQLITE_OK, "Read-only SQLite check failed")
    func scalar(_ sql: String) throws -> Int {
        var st: OpaquePointer?
        defer { sqlite3_finalize(st) }
        try check(sqlite3_prepare_v2(handle, sql, -1, &st, nil) == SQLITE_OK && sqlite3_step(st) == SQLITE_ROW,
                  "SQLite PRAGMA failed")
        return Int(sqlite3_column_int64(st, 0))
    }
    return try (scalar("PRAGMA page_count") - scalar("PRAGMA freelist_count")) * scalar("PRAGMA page_size")
}

private func privacy(_ file: URL) throws {
    let db = try Store(url: file)
    let flags = try FileManager.default.attributesOfItem(atPath: file.deletingLastPathComponent().path)
    try check((flags[.posixPermissions] as? NSNumber)?.intValue == 0o700, "Directory should be private")
    let weird = "quote' OR 1=1 -- 节点"
    var original = sample(epoch, host: weird)
    var fixtures = original["processes"] as! [Row]
    for i in fixtures.indices {
        var observed = fixtures[i]["observation"] as! Row
        observed.merge(["rank": 0, "world": 8, "runId": "00112233445566778899aabb", "phase": "backward",
                        "step": 22, "stepScope": "matched", "logAt": epoch, "output": "file", "config": true, "activeLayer": 0] as Row) { _, v in v }
        fixtures[i]["observation"] = observed
    }
    original["processes"] = fixtures
    try db.append(original)
    try db.append(sample(epoch + 2))
    try db.append(sample(epoch))
    try db.append(sample(epoch + 1))
    try db.append(sample(epoch + 1, source: "replacement"))
    for timestamp in [epoch, epoch + 3] {
        var demo = sample(timestamp, source: demoSource)
        demo["demo"] = true
        try db.append(demo)
    }
    try db.append(["ts": epoch + 4])
    try db.append(["host": "a"])
    try check(try timestamps(db) == [epoch, epoch + 1, epoch + 2], "Duplicate, demo, malformed row or ordering error")
    let latest = try db.recent(aliases: ["a", weird], since: epoch, now: epoch + 100)
    try check(latest?.host == "a" && latest?.ts == epoch + 2, "Newest local frame")
    let eligible = try db.recent(aliases: [weird], since: epoch, now: epoch + 100)
    try check(eligible?.host == weird && eligible?.ts == epoch, "Ignore removed aliases")
    try check(try db.recent(aliases: ["a"], since: epoch + 3, now: epoch + 4) == nil, "No expired samples")
    try check(try db.recent(aliases: ["a"], since: 0, now: epoch - 1) == nil, "No future samples")
    let range = try rows(db, from: epoch, to: epoch + 1)
    try check(range.count == 2 && range[0]["source"] as? String == "NVML" && range[1]["source"] as? String == "replacement",
              "Inclusive range or host/timestamp replacement error")
    try check(try rows(db, from: epoch + 1, to: epoch).isEmpty, "Inverted range must be empty")
    try check(try rows(db, "missing").isEmpty, "Cross-host history leak")
    let quoted = try rows(db, weird)
    try check(quoted.count == 1 && quoted[0]["host"] as? String == weird, "Literal host binding")
    guard let processes = quoted[0]["processes"] as? [Row],
          let device = (quoted[0]["gpus"] as? [Row])?.first else { throw TestFailure("Missing nested fields") }
    try check(processes.count == 2 && processes.allSatisfy { $0["command"] is NSNull }, "Command redaction")
    let savedJob=processes[0]["observation"] as? Row
    let foreign=processes[1]["observation"] as? Row
    try check(savedJob?["smSource"] as? String == "nvml", "Missing device activity source")
    try check(savedJob?["layers"] as? Int == 32 && savedJob?["sm"] as? Int == 0, "Missing observed data")
    try check(savedJob?["runId"] as? String == "00112233445566778899aabb" && savedJob?["rank"] as? Int == 0 &&
              savedJob?["config"] as? Bool == true && savedJob?["activeLayer"] as? Int == 0 &&
              savedJob?["phase"] as? String == "backward", "Missing distributed job or logged phase")
    try check(foreign?["runId"] == nil && foreign?["phase"] == nil, "Foreign distributed identity persisted")
    try check(savedJob?["stepScope"] as? String == "matched" && foreign?["stepScope"] == nil,
              "Step attribution persisted without its owning rank")
    try check(foreign?["started"] as? Int == 124 && foreign?["layers"] == nil && foreign?["family"] == nil,
              "Foreign model data persisted")
    try check(processes[0]["pid"] as? Int == 42 && processes[0]["memory"] as? Int == 100, "Process metadata lost")
    try check((original["processes"] as? [Row])?.first?["command"] is String, "Append mutated the caller's sample")
    try check(device["util"] as? Int == 0 && device["temp"] is NSNull, "Null and zero must stay distinct")
    var dispatch = original
    dispatch["host"] = "dispatch"
    for i in fixtures.indices {
        var observed = fixtures[i]["observation"] as! Row
        observed["phase"] = nil
        observed["activeLayer"] = nil
        observed["route"] = ["expert":5, "peer":1, "tokens":0]
        fixtures[i]["observation"] = observed
    }
    dispatch["processes"] = fixtures
    try db.append(dispatch)
    let workers = try rows(db, "dispatch")[0]["processes"] as! [Row]
    let route = (workers[0]["observation"] as? Row)?["route"] as? [String:Int]
    try check(route == ["expert":5, "peer":1, "tokens":0], "MoE dispatch did not round trip")
    try check((workers[1]["observation"] as? Row)?["route"] == nil, "Foreign dispatch persisted")
    var unknown = sample(epoch + 4)
    unknown["processes"] = NSNull()
    try db.append(unknown)
    var empty = sample(epoch + 5)
    empty["processes"] = [Row]()
    try db.append(empty)
    let states = try rows(db, from: epoch + 4)
    try check(states[0]["processes"] is NSNull && (states[1]["processes"] as? [Row])?.isEmpty == true,
              "Unknown and empty process lists must stay distinct")
    let files = try FileManager.default.contentsOfDirectory(at: file.deletingLastPathComponent(), includingPropertiesForKeys: nil)
    for item in files {
        let bytes = try Data(contentsOf: item)
        for marker in [secret, demoSource] {
            try check(bytes.range(of: Data(marker.utf8)) == nil, "Sensitive command or DEMO bytes in \(item.lastPathComponent)")
        }
    }
    print("✓ SQLite host isolation, inclusive ranges, duplicate replacement, DEMO rejection and redaction including WAL")
}

private func cpuHistory(_ file: URL) throws {
    let name = "AMD EPYC 9654 96-Core Processor"
    do {
        let db = try Store(url: file)
        var legacy = sample(epoch)
        legacy["system"] = ["cores": 192]
        try db.append(legacy)
        var current = sample(epoch + 1)
        current["system"] = ["cores": 192, "cpuModel": name] as Row
        try db.append(current)
    }
    let saved = try rows(Store(url: file)).compactMap { $0["system"] as? Row }
    try check(saved.count == 2 && saved[0]["cpuModel"] == nil && saved[0]["cores"] as? Int == 192 &&
              saved[1]["cpuModel"] as? String == name, "CPU model missing or backfilled into legacy history")
    print("✓ SQLite CPU model after reopen and legacy frames without model names")
}

private func eventHistory(_ file: URL) throws {
    let events: [Row] = [["step": 3, "phase": "forward", "activeLayer": 0],
                         ["step": 3, "route": ["peer":1, "tokens":33, "expert":2]],
                         ["step": 3, "phase": "backward", "activeLayer": 1],
                         ["step": 3, "phase": "optimizer"]]
    let job: Row = ["started": 7, "output": "file", "scope": "owner", "logAt": epoch, "step": 3,
                    "layers": 2, "world": 2, "rank": 0, "stepScope": "matched", "events": events]
    func clean(_ patch: Row) -> [Row]? {
        JobObservation.clean(job.merging(patch) { _,b in b }, remote: epoch)?["events"] as? [Row]
    }
    for patch: Row in [["output":"tty"], ["stepScope":"mismatch"], ["scope":"other"], ["step":2],
                       ["events": events + [["step": 2, "phase":"forward"]]], ["layers": 1],
                       ["phase":"forward"], ["events": Array(repeating: events[0], count: 33)],
                       ["events":[["step": 3, "phase":"optimizer", "activeLayer": 0]]],
                       ["events":[["step": 3, "phase":"optimizer", "path":secret]]],
                       ["events":[["step": 3, "route": ["peer":2, "tokens":33, "expert":2]]]]] {
        try check(clean(patch) == nil, "Accepted invalid phase history")
    }
    try check(clean(["phase":"optimizer"])?.count == 4 && clean(["step":4])?.count == 4,
              "A scalar phase or later metric wrongly dropped ordered events")
    do {
        let db = try Store(url: file)
        var frame = sample(epoch)
        var processes = frame["processes"] as! [Row]
        processes[0]["observation"] = JobObservation.clean(job, remote: epoch)
        frame["processes"] = processes
        try db.append(frame)
    }
    let reloaded = try rows(Store(url: file))[0]["processes"] as! [Row]
    let saved = (reloaded[0]["observation"] as? Row)?["events"] as? [Row]
    try check(saved?.compactMap { $0["phase"] as? String } == ["forward","backward","optimizer"] &&
              (saved?[1]["route"] as? [String:Int])?["tokens"] == 33, "Changed phase order or lost dispatch")
    print("✓ SQLite ordered phases, expert dispatch, repeated steps and invalid event rejection")
}

private func stepSeries(_ file: URL) throws {
    let curve: [Row] = [["step": 0, "loss": 2.125], ["step": 4, "lr": 0],
                        ["step": 8, "loss": 0, "lr": 2e-5]]
    let latest: Row = ["started": 17, "scope": "owner", "rank": 0, "world": 4,
                       "stepScope": "matched", "output": "file", "logAt": epoch,
                       "step": 8, "loss": 0, "lr": 2e-5, "series": curve]
    do {
        let db = try Store(url: file)
        for index in 0..<6 {
            var frame = sample(epoch + index)
            var processes = frame["processes"] as! [Row]
            var job = latest
            switch index {
            case 0:
                // Recheck the already-normalized wire representation at storage time.
                job = JobObservation.clean(latest, remote: epoch)!
            case 1: job["series"] = nil  // legacy sample
            case 2: job["series"] = [["step": 1, "raw": secret], curve[2]] as [Row]
            case 3: job["series"] = [["step": 2, "loss": Double.infinity], curve[2]] as [Row]
            case 4: job["stepScope"] = "mismatch"
            default: job["stepScope"] = nil
            }
            processes[0]["observation"] = job
            var foreign = latest
            foreign["scope"] = "other"
            processes[1]["observation"] = foreign
            frame["processes"] = processes
            try db.append(frame)
        }
    }
    let reopened = try Store(url: file)
    let samples = try rows(reopened)
    try check(samples.count == 6, "Invalid series discarded a complete sample")
    for (index, frame) in samples.enumerated() {
        let processes = frame["processes"] as! [Row]
        let job = processes[0]["observation"] as! Row
        try check(job["step"] as? Int == 8, "Missing latest logged step")
        try check((processes[1]["observation"] as? Row)?["series"] == nil, "Foreign series persisted")
        if index == 0 {
            guard let saved = job["series"] as? [Row], saved.count == curve.count else {
                throw TestFailure("Step series did not survive database reopen")
            }
            try check(saved.compactMap { $0["step"] as? Int } == [0, 4, 8] &&
                      saved[0]["loss"] as? Double == 2.125 && saved[0]["lr"] == nil &&
                      saved[1]["loss"] == nil && saved[1]["lr"] as? Double == 0 &&
                      saved[2]["loss"] as? Double == 0 && saved[2]["lr"] as? Double == 2e-5,
                      "Step values, optional fields or zeros changed")
        } else {
            try check(job["series"] == nil, "Unverified or invalid curve persisted")
            if index != 4 { try check(job["lr"] as? Double == 2e-5, "Legacy scalar metrics lost") }
        }
    }
    let files = try FileManager.default.contentsOfDirectory(at: file.deletingLastPathComponent(), includingPropertiesForKeys: nil)
    for item in files {
        let data = try Data(contentsOf: item)
        try check(data.range(of: Data(secret.utf8)) == nil, "Unexpected log field reached SQLite or WAL")
    }
    print("✓ SQLite step series after reopen, optional metrics, legacy scalars and rank privacy")
}

private func retention(_ file: URL) throws {
    let db = try Store(url: file)
    try db.configure(hours: 48, megabytes: 32, now: epoch - 2 * hour)
    for t in [epoch - 2 * hour, epoch - hour - 1, epoch - hour, epoch - hour + 1, epoch] {
        try db.append(sample(t))
        try db.append(sample(t, host: "b"))
    }
    try db.configure(hours: 1, megabytes: 32, now: epoch)
    for host in ["a", "b"] {
        try check(try timestamps(db, host) == [epoch - hour, epoch - hour + 1, epoch], "Retention boundary for \(host)")
    }
    try db.append(sample(epoch + 15_001))
    try check(try timestamps(db) == [epoch, epoch + 15_001], "Periodic trim on append")
    try check(try timestamps(db, "b") == [epoch], "Periodic trim must cover other hosts")
    try db.configure(hours: 0, megabytes: 0, now: epoch + hour)
    try check(try timestamps(db) == [epoch, epoch + 15_001], "Lower retention clamp")
    try db.configure(hours: 9999, megabytes: 32, now: epoch + 720 * hour + 1)
    try check(try timestamps(db) == [epoch + 15_001], "Upper retention clamp")
    print("✓ Time retention, exact cutoff, configuration limits and periodic multi-host cleanup")
}

private func paging(_ file: URL) throws {
    let db = try Store(url: file)
    for i in 0..<1025 {
        try db.append(sample(epoch + i * 2))
    }
    let first = try db.page(host: "a", start: epoch, end: epoch + 2048)
    try check(first.lines.count == 512 && first.next == epoch + 1024, "First page cursor")
    // A writer may append to the same database between two pages.
    try db.append(sample(epoch + 2049))
    try db.append(sample(epoch + 1024, host: "b"))
    let middle = try db.page(host: "a", start: first.next!, end: epoch + 2048)
    try check(middle.lines.count == 512 && middle.next == epoch + 2048, "Second page cursor")
    let last = try db.page(host: "a", start: middle.next!, end: epoch + 2048)
    try check(last.lines.count == 1 && last.next == nil, "Inclusive end across pages")
    try check(try timestamps(db) == (0...1024).map { epoch + 2 * $0 } + [epoch + 2049], "Lost or duplicated row")
    print("✓ Indexed history pages with interleaved writes and a fixed end")
}

private func capacity(_ file: URL) throws {
    let db = try Store(url: file)
    try db.configure(hours: 24, megabytes: 32, now: epoch)
    let payload = String(repeating: "A", count: 256 * 1024)
    let count = 44
    for i in 0..<count {
        var row = sample(epoch + i)
        row["note"] = payload
        try db.append(row)
    }
    var cancelled = 0, batches = 0, total = 0
    try db.read(host: "a", start: epoch, end: epoch + count) { _ in cancelled += 1; return false }
    try db.read(host: "a", start: epoch, end: epoch + count) { chunk in
        batches += 1
        total += chunk.count
        return true
    }
    try check(cancelled == 1 && batches > 1 && total == count, "Batched read or cancellation failed")
    print("✓ Bounded chunked reads and early cancellation")
    let before = try occupied(file)
    let limit = 8 * 1_048_576
    try check(before > limit, "Fixture must exceed target limit")
    try db.configure(hours: 24, megabytes: 8, now: epoch + count)
    let after = try occupied(file)
    let saved = try timestamps(db)
    print("Capacity trim \(before) → \(after) live bytes, \(count) → \(saved.count) rows")
    try check(after <= limit, "Logical SQLite size still exceeds configured limit")
    try check(!saved.isEmpty && saved.count < count, "Size eviction must keep recent samples that fit")
    try check(saved == Array((epoch + count - saved.count)..<(epoch + count)), "Oldest samples must be evicted first")
    print("✓ Capacity retention preserves the newest samples")

    // Samples from several hosts can arrive in the same millisecond.
    // A cutoff expressed solely as ts <= target can evict every tied row.
    let sameTime = epoch + 2 * hour
    try db.configure(hours: 1, megabytes: 32, now: sameTime)
    for i in 0..<count {
        var row = sample(sameTime, host: "same-\(i)")
        row["note"] = payload
        try db.append(row)
    }
    try db.configure(hours: 1, megabytes: 8, now: sameTime)
    var remaining = 0
    for i in 0..<count { remaining += try timestamps(db, "same-\(i)").count }
    try check(remaining > 0 && remaining < count, "Samples sharing a timestamp were all deleted")
    try check(try occupied(file) <= limit, "Size limit not applied to samples with identical timestamps")
    print("✓ Size eviction handles identical timestamps on multiple hosts")
}

private func recordingWindows(_ file: URL) throws {
    let db = try Store(url: file)
    let name = "node'quoted"
    for i in 0...900 {
        try db.append(sample(epoch + 500 * i, host: name))
    }
    try db.append(sample(epoch + 999))
    let base = epoch + hour
    for i in 0...30 { try db.append(sample(base + 30_000 * i, host: name)) }
    let last = base + 930_001
    try db.append(sample(last, host: name))
    let first = try db.recordings(host: name, since: epoch, through: last, limit: 2)
    try check(first.more && first.windows == [
        Store.Recording(start: last, end: last, count: 1),
        Store.Recording(start: base + 30_000, end: base + 900_000, count: 30)
    ], "Should split gaps over 30s and keep clips shorter than 15 minutes")
    let older = try db.recordings(host: name, since: epoch, through: first.windows.last!.start - 1)
    try check(!older.more && older.windows == [
        Store.Recording(start: base, end: base, count: 1),
        Store.Recording(start: epoch + 500, end: epoch + 450_000, count: 900),
        Store.Recording(start: epoch, end: epoch, count: 1)
    ], "A cursor should not skip, repeat, mix hosts or exceed the frame limit")
    let trimmed = try db.recordings(host: name, since: epoch + 500, through: epoch + 1000)
    try check(trimmed.windows.first?.count == 2 && !trimmed.more, "Inclusive cutoff")
    try check(try db.recordings(host: "absent", since: epoch, through: last).windows.isEmpty, "Unknown host")
    print("✓ Recording pagination, host isolation, gaps and frame bounds")
}

// A day of timestamps, accelerated. No SSH, wall-clock endurance or GPU work.
private func dayReplay(_ file: URL) throws {
    let count = 86_400
    let hosts = ["alpha.invalid", "beta.invalid"]
    let finish = epoch + (count - 1) * 1000
    let start = Date()
    do {
        let db = try Store(url: file)
        try db.configure(hours: 24, megabytes: 384, now: epoch)
        for i in 0..<count {
            try autoreleasepool {
                for host in hosts {
                    try db.append(sample(epoch + i * 1000, host: host))
                }
            }
        }
    }
    let written = Date()
    let db = try Store(url: file)
    var pages = 0
    for host in hosts {
        var cursor: Int? = epoch
        var seen = 0
        while let first = cursor {
            try autoreleasepool {
                let page = try db.page(host: host, start: first, end: finish)
                try check(!page.lines.isEmpty && page.lines.count <= 512, "Page count")
                for text in page.lines {
                    let row = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? Row
                    try check(row?["host"] as? String == host && row?["ts"] as? Int == epoch + seen * 1000,
                              "Lost or misplaced sample")
                    seen += 1
                }
                pages += 1
                cursor = page.next
            }
        }
        try check(seen == count, "Incorrect day count")
    }
    print("✓ Accelerated two-host day, \(count * hosts.count) samples, \(pages) pages, \(try occupied(file)) bytes")
    print("Write \(written.timeIntervalSince(start)) s · read/decode \(Date().timeIntervalSince(written)) s")
}

@main struct StoreTests {
    static func main() {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        do {
            defer { try? FileManager.default.removeItem(at: root) }
            if ProcessInfo.processInfo.environment["MF_STORE_DAY"] == "1" {
                try dayReplay(root.appendingPathComponent("day/data.sqlite"))
                return
            }
            let file = root.appendingPathComponent("privacy/data.sqlite")
            try privacy(file)
            try check(try timestamps(Store(url: file)) == [epoch, epoch + 1, epoch + 2, epoch + 4, epoch + 5], "Reopen lost rows")
            print("✓ Reopening an existing history")
            try cpuHistory(root.appendingPathComponent("cpu/data.sqlite"))
            try eventHistory(root.appendingPathComponent("events/data.sqlite"))
            try stepSeries(root.appendingPathComponent("series/data.sqlite"))
            try retention(root.appendingPathComponent("retention/data.sqlite"))
            try recordingWindows(root.appendingPathComponent("recordings/data.sqlite"))
            try paging(root.appendingPathComponent("paging/data.sqlite"))
            try capacity(root.appendingPathComponent("capacity/data.sqlite"))
        } catch {
            FileHandle.standardError.write(Data("Test failed: \(error)\n".utf8))
            exit(1)
        }
    }
}
