import Foundation

/// Same whitelist on the wire and again before SQLite persistence.
/// The payload has no free-form strings, command arguments, file names or log text.
enum JobObservation {
    typealias Object = [String: Any]
    private static let families = Set(["Llama", "Qwen", "Mixtral", "Mistral", "GPT", "BERT",
        "DeepSeek", "T5", "Gemma", "Falcon", "Baichuan", "Bloom", "GLM", "OPT", "ViT",
        "ResNet", "Stable Diffusion"])
    private static let launchers = Set(["Megatron", "DeepSpeed", "torchrun", "Transformers", "Accelerate", "PyTorch"])

    static func clean(_ value: Any?, remote: Int, hints: Bool = true, elapsed: Double? = nil) -> Object? {
        guard let row = value as? Object else { return nil }
        func amount(_ key: String, _ max: Double) -> Double? {
            guard let n = row[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
                  n.doubleValue >= 0, n.doubleValue <= max else { return nil }
            return n.doubleValue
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
            if job["sm"] != nil || job["mem"] != nil { job["smAt"] = t }
        }
        guard scope == "owner", hints else { return job }
        if let family = row["family"] as? String, families.contains(family) { job["family"] = family }
        if let launcher = row["launcher"] as? String, launchers.contains(launcher) { job["launcher"] = launcher }
        for key in ["layers", "heads", "experts", "tp", "pp", "dp", "ep", "cp"] {
            job[key] = integer(key, max: 65536)
        }
        for key in ["hidden", "seq", "batch"] { job[key] = integer(key, max: 1 << 30) }
        if let output = row["output"] as? String, ["file", "pipe", "tty", "unavailable"].contains(output) {
            job["output"] = output
        }
        // An append-only output may still contain a previous run. Allow a small
        // margin for procfs tick rounding and sequential collection.
        if job["output"] as? String == "file", let step = integer("step", min: 0), let at = integer("logAt"), at <= remote,
           elapsed.map({ Double(remote - at) <= $0 * 1000 + 1000 }) ?? true {
            job["step"] = step
            job["logAt"] = at
            job["total"] = integer("total", min: Swift.max(1, step))
            job["loss"] = amount("loss", 1e12)
            job["lr"] = amount("lr", 1e12)
        }
        return job
    }
}
