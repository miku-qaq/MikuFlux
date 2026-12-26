import Foundation

@main struct TrainingTest {
  static func main() throws {
    let error = LocalTraining(width: 4, length: 7).checkGradients()
    precondition(error.isFinite && error < 1e-6)
    let result = LocalTraining().run()
    let losses = result["losses"] as! [Double]
    precondition(
      losses.count == 3 && losses.allSatisfy { $0.isFinite && $0 > 0 } && losses[2] < losses[0])
    precondition(losses == LocalTraining().run()["losses"] as! [Double])
    let events = result["traceEvents"] as! [[String: Any]]
    for name in ["Forward", "Backward", "Optimizer Step", "Causal Attention"] {
      precondition(events.filter { $0["name"] as? String == name }.count == 3)
    }
    precondition(events.allSatisfy { ($0["dur"] as? Double ?? 0) > 0 })
    let data = try JSONSerialization.data(withJSONObject: result)
    if CommandLine.arguments.count == 2 {
      try data.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
    }
    print(
      "PASS CPU training, maximum gradient error", error, "parameters", result["parameters"]!,
      "losses", losses, "events", events.count)
  }
}
