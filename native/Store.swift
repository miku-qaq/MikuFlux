import Foundation
import SQLite3

/// Accessed exclusively on the persistence queue. DB contains real samples only.
final class Store {
  private var db: OpaquePointer?
  private var keepHours = 24
  private var limit = 512 * 1_048_576
  private let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
  private var lastTrim = 0
  struct Failure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
  }

  init(url: URL) throws {
    try FileManager.default.createDirectory(
      at: url.deletingLastPathComponent(), withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o700])
    guard
      sqlite3_open_v2(url.path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nil) == SQLITE_OK
    else {
      throw Failure("Cannot open history database.")
    }
    sqlite3_busy_timeout(db, 2000)
    try run(
      """
      PRAGMA auto_vacuum=INCREMENTAL;
      PRAGMA journal_mode=WAL;
      PRAGMA wal_autocheckpoint=128;
      PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS samples(host TEXT, ts INTEGER, body BLOB NOT NULL, PRIMARY KEY(host,ts)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS chronological ON samples(ts);
      """)
  }
  deinit { sqlite3_close(db) }
  private func check(_ rc: Int32) throws {
    if rc != SQLITE_OK && rc != SQLITE_DONE { throw Failure(String(cString: sqlite3_errmsg(db))) }
  }
  private func run(_ sql: String) throws { try check(sqlite3_exec(db, sql, nil, nil, nil)) }
  private func scalar(_ sql: String) throws -> Int {
    var st: OpaquePointer?
    try check(sqlite3_prepare_v2(db, sql, -1, &st, nil))
    defer { sqlite3_finalize(st) }
    let rc = sqlite3_step(st)
    guard rc == SQLITE_ROW else {
      try check(rc)
      return 0
    }
    return Int(sqlite3_column_int64(st, 0))
  }
  func configure(hours: Int, megabytes: Int, now: Int) throws {
    keepHours = min(720, max(1, hours))
    limit = min(8192, max(8, megabytes)) * 1_048_576
    try trim(now)
  }
  private func trim(_ now: Int) throws {
    try run("DELETE FROM samples WHERE ts < \(now-keepHours*3_600_000)")
    let size = try scalar("PRAGMA page_size")
    func occupied() throws -> Int {
      try (scalar("PRAGMA page_count") - scalar("PRAGMA freelist_count")) * size
    }
    var bytes = try occupied()
    while bytes > limit {
      let total = try scalar("SELECT count(*) FROM samples")
      let n = max(1, min(512, total * (bytes - limit) / bytes))
      try run(
        "DELETE FROM samples WHERE (host,ts) IN (SELECT host,ts FROM samples ORDER BY ts,host LIMIT \(n))"
      )
      if sqlite3_changes(db) == 0 { break }
      bytes = try occupied()
    }
    if try scalar("PRAGMA freelist_count") > 0 { try run("PRAGMA incremental_vacuum") }
    lastTrim = now
  }
  func append(_ sample: [String: Any]) throws {
    guard sample["demo"] == nil, let host = sample["host"] as? String,
      let ts = sample["ts"] as? Int
    else { return }
    var safe = sample
    // Keep only known process fields. Thread names and command paths stay out of history.
    if let procs = sample["processes"] as? [[String: Any]] {
      safe["processes"] = procs.map { row -> [String: Any] in
        var r = row.filter { ["pid", "gpu", "user", "name", "memory", "elapsed"].contains($0.key) }
        if let remote = sample["remoteTs"] as? Int {
          r["observation"] = JobObservation.clean(row["observation"], remote: remote, elapsed: (row["elapsed"] as? NSNumber)?.doubleValue)
        }
        r["command"] = NSNull()
        r["framework"] = NSNull()
        if let hint = row["framework"] as? String, hint == "pytorch" || hint == "pytorch-autograd" {
          r["framework"] = hint
        }
        return r
      }
    } else {
      safe["processes"] = NSNull()
    }
    let data = try JSONSerialization.data(withJSONObject: safe)
    var st: OpaquePointer?
    try check(sqlite3_prepare_v2(db, "INSERT OR REPLACE INTO samples VALUES(?,?,?)", -1, &st, nil))
    defer { sqlite3_finalize(st) }
    sqlite3_bind_text(st, 1, host, -1, transient)
    sqlite3_bind_int64(st, 2, Int64(ts))
    try data.withUnsafeBytes { ptr in
      try check(sqlite3_bind_blob(st, 3, ptr.baseAddress, Int32(ptr.count), transient))
    }
    try check(sqlite3_step(st))
    if abs(ts - lastTrim) >= 15000 { try trim(ts) }
  }

  /// A cursor is an inclusive timestamp in the (host, ts) primary key. Drop
  /// the statement between pages so collection and retention can keep running.
  func page(host: String, start: Int, end: Int) throws -> (lines: [String], next: Int?) {
    var st: OpaquePointer?
    try check(sqlite3_prepare_v2(db,
      "SELECT ts, body FROM samples WHERE host=? AND ts BETWEEN ? AND ? ORDER BY ts LIMIT 513",
      -1, &st, nil))
    defer { sqlite3_finalize(st) }
    try check(sqlite3_bind_text(st, 1, host, -1, transient))
    try check(sqlite3_bind_int64(st, 2, Int64(start)))
    try check(sqlite3_bind_int64(st, 3, Int64(end)))
    var lines = [String]()
    var bytes = 0
    while true {
      let rc = sqlite3_step(st)
      guard rc == SQLITE_ROW else {
        try check(rc)
        return (lines, nil)
      }
      let count = Int(sqlite3_column_bytes(st, 1))
      // Always make progress on one large sample. The cursor points to the
      // first unread row, not the previous timestamp plus an unsafe offset.
      if lines.count == 512 || (!lines.isEmpty && bytes + count > 640 * 1024) {
        return (lines, Int(sqlite3_column_int64(st, 0)))
      }
      if let ptr = sqlite3_column_blob(st, 1) {
        lines.append(String(decoding: UnsafeRawBufferPointer(start: ptr, count: count), as: UTF8.self))
        bytes += count
      }
    }
  }

  func read(host: String, start: Int, end: Int, send: ([String]) -> Bool) throws {
    var cursor: Int? = start
    while let first = cursor {
      let batch = try page(host: host, start: first, end: end)
      if !batch.lines.isEmpty && !send(batch.lines) { return }
      cursor = batch.next
    }
  }
}

extension Store {
  /// Only resume retained samples for a host still listed in the user's SSH config.
  /// Read one indexed timestamp per alias, never scan or decode the whole recording.
  func recent(aliases: [String], since: Int, now: Int) throws -> (host: String, ts: Int)? {
    var st: OpaquePointer?
    try check(sqlite3_prepare_v2(db,
      "SELECT ts FROM samples WHERE host=? AND ts BETWEEN ? AND ? ORDER BY ts DESC LIMIT 1",
      -1, &st, nil))
    defer { sqlite3_finalize(st) }
    var latest: (host: String, ts: Int)?
    for alias in aliases {
      try check(sqlite3_reset(st))
      try check(sqlite3_bind_text(st, 1, alias, -1, transient))
      try check(sqlite3_bind_int64(st, 2, Int64(since)))
      try check(sqlite3_bind_int64(st, 3, Int64(now)))
      let rc = sqlite3_step(st)
      if rc == SQLITE_ROW {
        let ts = Int(sqlite3_column_int64(st, 0))
        if ts > (latest?.ts ?? Int.min) { latest = (alias, ts) }
      } else { try check(rc) }
    }
    return latest
  }
}

extension Store {
  /// A recording is a bounded window of local samples, not a claim about a
  /// training run. Read only the indexed timestamps, newest first.
  struct Recording: Equatable {
    var start: Int
    let end: Int
    var count: Int
  }

  func recordings(host: String, since: Int, through: Int, limit: Int = 32) throws
    -> (windows: [Recording], more: Bool)
  {
    guard !host.isEmpty, through >= since, limit > 0 else { return ([], false) }
    var st: OpaquePointer?
    try check(sqlite3_prepare_v2(db,
      "SELECT ts FROM samples WHERE host=? AND ts BETWEEN ? AND ? ORDER BY ts DESC", -1, &st, nil))
    defer { sqlite3_finalize(st) }
    try check(sqlite3_bind_text(st, 1, host, -1, transient))
    try check(sqlite3_bind_int64(st, 2, Int64(since)))
    try check(sqlite3_bind_int64(st, 3, Int64(through)))
    var windows = [Recording]()
    while true {
      let rc = sqlite3_step(st)
      guard rc == SQLITE_ROW else {
        try check(rc)
        return (windows, false)
      }
      let ts = Int(sqlite3_column_int64(st, 0))
      if let last = windows.last, last.start - ts <= 30_000,
        last.end - ts < 900_000, last.count < 900
      {
        windows[windows.count - 1].start = ts
        windows[windows.count - 1].count += 1
      } else {
        if windows.count == min(limit, 32) { return (windows, true) }
        windows.append(Recording(start: ts, end: ts, count: 1))
      }
    }
  }
}
