import Foundation

/// Same whitelist on the wire and again before SQLite persistence.
/// The payload has no free-form strings, command arguments, file names or log text.
enum JobObservation {
    typealias Object = [String: Any]
    private static let families = Set(["Llama", "Qwen", "Mixtral", "Mistral", "GPT", "BERT",
        "DeepSeek", "T5", "Gemma", "Falcon", "Baichuan", "Bloom", "GLM", "OPT", "ViT",
        "ResNet", "Stable Diffusion"])
    private static let launchers = Set(["Megatron", "DeepSpeed", "torchrun", "Transformers", "Accelerate", "PyTorch", "UniAP"])

    private static func bounded(_ value: Any?, max: Double) -> Double? {
        guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
              n.doubleValue.isFinite, n.doubleValue >= 0, n.doubleValue <= max else { return nil }
        return n.doubleValue
    }

    // The latest point must match the independently checked file observation.
    // Reject the whole curve on a bad point so gaps cannot conceal a reset.
    private static func series(_ row: Object, job: Object, step: Int) -> [Object]? {
        guard let items = row["series"] as? [Any], (2...32).contains(items.count),
              let latest = row["step"] as? NSNumber, !CFNumberIsFloatType(latest) else { return nil }
        // An invalid rank must not silently turn a shared log into a single-worker log.
        if row["rank"] != nil || row["world"] != nil || row["runId"] != nil || row["stepScope"] != nil {
            guard job["rank"] != nil, job["stepScope"] as? String == "matched" else { return nil }
        }
        var accepted = [Object]()
        var previous = -1
        for item in items {
            guard let point = item as? Object, point.count <= 3,
                  let n = point["step"] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
                  !CFNumberIsFloatType(n), let i = Int(exactly: n), previous < i, i <= step
            else { return nil }
            var clean: Object = ["step": i]
            for key in ["loss", "lr"] where point[key] != nil {
                guard let v = bounded(point[key], max: 1e12) else { return nil }
                clean[key] = v
            }
            guard point.count == clean.count else { return nil }
            accepted.append(clean)
            previous = i
        }
        guard previous == step, let last = accepted.last else { return nil }
        for key in ["loss", "lr"] {
            guard (row[key] == nil || job[key] != nil),
                  (last[key] as? Double) == (job[key] as? Double) else { return nil }
        }
        return accepted
    }

    private static func dispatch(_ value: Any?, world: Int) -> [String: Int]? {
        guard let route = value as? Object, route.count == 3 else { return nil }
        func count(_ key: String, limit: Int) -> Int? {
            guard let n = route[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
                  !CFNumberIsFloatType(n), let i = Int(exactly: n), i >= 0, i < limit else { return nil }
            return i
        }
        // A configured expert count can be local. Keep the original reported ID.
        guard let expert = count("expert", limit: 65536), let peer = count("peer", limit: world),
              let tokens = count("tokens", limit: 1 << 31) else { return nil }
        return ["expert": expert, "peer": peer, "tokens": tokens]
    }

    // Ordered log evidence, without synthetic timestamps or assumptions about
    // how many forward/backward passes a worker performs per optimizer step.
    private static func logEvents(_ row: Object, job: Object, step: Int, layers: Int) -> [Object]? {
        guard let items = row["events"] as? [Any], (1...32).contains(items.count) else { return nil }
        if row["rank"] != nil || row["world"] != nil || row["runId"] != nil || row["stepScope"] != nil {
            guard job["rank"] != nil, job["stepScope"] as? String == "matched" else { return nil }
        }
        func index(_ value: Any?) -> Int? {
            guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
                  !CFNumberIsFloatType(n), let i = Int(exactly: n), i >= 0 else { return nil }
            return i
        }
        var result = [Object]()
        var previous = 0
        for item in items {
            guard let point = item as? Object, let i = index(point["step"]),
                  previous <= i, i <= step else { return nil }
            var entry: Object = ["step": i]
            if let phase = point["phase"] as? String, ["forward", "backward", "optimizer"].contains(phase) {
                entry["phase"] = phase
                if let layer = index(point["activeLayer"]), phase != "optimizer", layer < layers {
                    entry["activeLayer"] = layer
                }
            } else if let world = job["world"] as? Int, let route = dispatch(point["route"], world: world) {
                entry["route"] = route
            } else { return nil }
            guard entry.count == point.count else { return nil }
            previous = i
            result.append(entry)
        }
        if row["phase"] != nil || row["route"] != nil {
            guard let last = result.last, previous == step, job["phase"] != nil || job["route"] != nil,
                  last["phase"] as? String == job["phase"] as? String,
                  last["activeLayer"] as? Int == job["activeLayer"] as? Int,
                  last["route"] as? [String:Int] == job["route"] as? [String:Int] else { return nil }
        }
        return result
    }

    static func clean(_ value: Any?, remote: Int, hints: Bool = true, elapsed: Double? = nil) -> Object? {
        guard let row = value as? Object else { return nil }
        func amount(_ key: String, _ max: Double) -> Double? {
            bounded(row[key], max: max)
        }
        func integer(_ key: String, max: Int = 9_007_199_254_740_991, min: Int = 1) -> Int? {
            guard let n = amount(key, Double(max)), let i = Int(exactly: n), i >= min else { return nil }
            return i
        }
        guard let started = integer("started"),
              let scope = row["scope"] as? String, ["owner", "other", "unknown"].contains(scope)
        else { return nil }
        var job: Object = ["started": started, "scope": scope]
        job["cpu"] = amount("cpu", 100_000_000)
        if let t = integer("smAt"), t <= remote, remote - t <= 5_000 {
            job["sm"] = amount("sm", 100)
            job["mem"] = amount("mem", 100)
            if job["sm"] != nil || job["mem"] != nil {
                job["smAt"] = t
                if row["smSource"] as? String == "nvml" { job["smSource"] = "nvml" }
            }
        }
        guard scope == "owner", hints else { return job }
        if let launcher = row["launcher"] as? String, launchers.contains(launcher) { job["launcher"] = launcher }
        if let world = integer("world", max: 65536, min: 2),
           let rank = integer("rank", max: world - 1, min: 0) {
            job["rank"] = rank
            job["world"] = world
            if let id = row["runId"] as? String, id.utf8.count == 24,
               id.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) {
                job["runId"] = id
            }
        }
        if let output = row["output"] as? String, ["file", "pipe", "tty", "unavailable"].contains(output) {
            job["output"] = output
        }
        // An append-only output may still contain a previous run. Allow a small
        // margin for procfs tick rounding and sequential collection.
        if job["output"] as? String == "file", let step = integer("step", min: 0), let at = integer("logAt"), at <= remote,
           elapsed.map({ Double(remote - at) <= $0 * 1000 + 1000 }) ?? true {
            job["step"] = step
            job["logAt"] = at
            if job["rank"] != nil, let attribution = row["stepScope"] as? String,
               ["matched", "mismatch"].contains(attribution) {
                job["stepScope"] = attribution
            }
            // Keep the conflict visible for shared outputs, but never attach
            // a different rank's loss, phase, or dispatch to this worker.
            if job["stepScope"] as? String != "mismatch" {
                job["total"] = integer("total", min: Swift.max(1, step))
                job["loss"] = amount("loss", 1e12)
                job["lr"] = amount("lr", 1e12)
                job["series"] = series(row, job: job, step: step)
                if row["route"] != nil {
                    if row["phase"] == nil, row["activeLayer"] == nil, let world = job["world"] as? Int {
                        job["route"] = dispatch(row["route"], world: world)
                    }
                } else if let phase = row["phase"] as? String, ["forward", "backward", "optimizer"].contains(phase) {
                    job["phase"] = phase
                    if phase != "optimizer" {
                        let count = integer("layers", max: 65536) ?? 65536
                        job["activeLayer"] = integer("activeLayer", max: count - 1, min: 0)
                    }
                }
                if row["events"] != nil {
                    job["events"] = logEvents(row, job: job, step: step, layers: integer("layers", max: 65536) ?? 65536)
                }
            }
        }
        // Merged dimensions can include a log dump. Drop the entire merged
        // set when its file predates the process, even on a second store pass.
        if let marker = row["config"] as? NSNumber, CFGetTypeID(marker) == CFBooleanGetTypeID(), marker.boolValue {
            guard job["step"] != nil else { return job }
            job["config"] = true
        }
        if let family = row["family"] as? String, families.contains(family) { job["family"] = family }
        for key in ["layers", "heads", "experts", "tp", "pp", "dp", "ep", "cp"] {
            job[key] = integer(key, max: 65536)
        }
        for key in ["hidden", "seq", "batch"] { job[key] = integer(key, max: 1 << 30) }
        return job
    }
}
