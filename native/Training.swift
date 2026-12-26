import Foundation

/// A small, self-contained CPU training run. No external models, downloads,
/// command line arguments or access to any of the monitored machines.
final class LocalTraining {
  typealias Object = [String: Any]
  private final class Matrix {
    let rows: Int
    let cols: Int
    var values: [Double]
    var grad: [Double]

    init(_ rows: Int, _ cols: Int) {
      self.rows = rows
      self.cols = cols
      values = .init(repeating: 0, count: rows * cols)
      grad = values
    }
  }

  private let width: Int
  private let ids: [Int]
  private let inputs: [Int]
  private let positions: [Int]
  private var parameters = [Matrix]()
  private var backward = [(String, String, () -> Void)]()
  private var stepIndex = 0
  private var module = ""
  private var velocity = [[Double]]()
  private var variance = [[Double]]()
  private var events = [Object]()
  private var origin: UInt64 = 0
  private var state: UInt64 = 39

  init(width: Int = 32, length: Int = 64) {
    let alphabet = Array("light moves through the quiet sky and circles home. ".utf8)
    let symbols = Set(alphabet).sorted()
    let sequence = (0...length).map { symbols.firstIndex(of: alphabet[$0 % alphabet.count])! }
    ids = sequence
    inputs = Array(sequence.dropLast())
    positions = Array(0..<length)
    self.width = width
    for (rows, cols) in [
      (symbols.count, width), (length, width), (width, width), (width, width),
      (width, width), (width, width), (width, 2 * width), (2 * width, width),
      (width, symbols.count),
    ] {
      let m = Matrix(rows, cols)
      let scale = sqrt(6 / Double(rows + cols))
      for i in m.values.indices {
        state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
        m.values[i] = (Double(state >> 11) / 4_503_599_627_370_496 - 1) * scale
      }
      parameters.append(m)
      velocity.append(m.grad)
      variance.append(m.grad)
    }
  }

  private func timed<T>(_ name: String, _ category: String = "cpu_op", _ operation: () -> T) -> T {
    guard origin > 0 else { return operation() }
    let component = module
    let start = DispatchTime.now().uptimeNanoseconds
    let value = operation()
    let finish = DispatchTime.now().uptimeNanoseconds
    if finish > start {
      // pid/tid identify the one logical lane in this file only.
      var args: Object = ["step": stepIndex]
      if !component.isEmpty { args["module"] = component }
      if component == "Attention" || component == "FFN" { args["layer"] = 0 }
      if name == "Next token cross entropy", let loss = value as? Double { args["loss"] = loss }
      events.append([
        "args": args,
        "ph": "X", "cat": category, "pid": 1, "tid": 1, "name": name,
        "ts": Double(start - origin) / 1000, "dur": Double(finish - start) / 1000,
      ])
    }
    return value
  }

  private func gather(_ a: Matrix, _ indices: [Int]) -> Matrix {
    let y = Matrix(indices.count, a.cols)
    for (row, index) in indices.enumerated() {
      for j in 0..<a.cols { y.values[row * a.cols + j] = a.values[index * a.cols + j] }
    }
    backward.append(
      (
        module,
        "Embedding gradient",
        {
          for (row, index) in indices.enumerated() {
            for j in 0..<a.cols { a.grad[index * a.cols + j] += y.grad[row * a.cols + j] }
          }
        }
      ))
    return y
  }

  private func add(_ a: Matrix, _ b: Matrix) -> Matrix {
    let y = Matrix(a.rows, a.cols)
    for i in y.values.indices { y.values[i] = a.values[i] + b.values[i] }
    backward.append(
      (
        module,
        "Residual gradient",
        {
          for i in y.values.indices {
            a.grad[i] += y.grad[i]
            b.grad[i] += y.grad[i]
          }
        }
      ))
    return y
  }

  private func multiply(_ a: Matrix, _ b: Matrix, _ name: String, transpose: Bool = false) -> Matrix
  {
    let n = transpose ? b.rows : b.cols
    let k = a.cols
    let y = Matrix(a.rows, n)
    timed("GEMM · " + name) {
      for i in 0..<a.rows {
        for p in 0..<k {
          let x = a.values[i * k + p]
          for j in 0..<n {
            y.values[i * n + j] += x * b.values[transpose ? j * k + p : p * n + j]
          }
        }
      }
    }
    backward.append(
      (
        module,
        "GEMM gradient · " + name,
        {
          for i in 0..<a.rows {
            for p in 0..<k {
              var da = 0.0
              let x = a.values[i * k + p]
              for j in 0..<n {
                let g = y.grad[i * n + j]
                let index = transpose ? j * k + p : p * n + j
                da += g * b.values[index]
                b.grad[index] += x * g
              }
              a.grad[i * k + p] += da
            }
          }
        }
      ))
    return y
  }

  // Row-wise LayerNorm with fixed unit scale and zero offset.
  private func normalize(_ a: Matrix) -> Matrix {
    let y = Matrix(a.rows, a.cols)
    let n = Double(a.cols)
    var inv = [Double]()
    for row in 0..<a.rows {
      let range = row * a.cols..<(row + 1) * a.cols
      let mean = a.values[range].reduce(0, +) / n
      var sum = 0.0
      for i in range {
        let delta = a.values[i] - mean
        sum += delta * delta
      }
      let scale = 1 / sqrt(sum / n + 1e-5)
      inv.append(scale)
      for i in range { y.values[i] = (a.values[i] - mean) * scale }
    }
    backward.append(
      (
        module,
        "LayerNorm gradient",
        {
          for row in 0..<a.rows {
            let range = row * a.cols..<(row + 1) * a.cols
            let mean = y.grad[range].reduce(0, +) / n
            var dot = 0.0
            for i in range { dot += y.grad[i] * y.values[i] }
            for i in range { a.grad[i] += inv[row] * (y.grad[i] - mean - y.values[i] * dot / n) }
          }
        }
      ))
    return y
  }

  private func activate(_ a: Matrix) -> Matrix {
    let y = Matrix(a.rows, a.cols)
    for i in y.values.indices { y.values[i] = tanh(a.values[i]) }
    backward.append(
      (
        module,
        "Tanh gradient",
        {
          for i in y.values.indices { a.grad[i] += y.grad[i] * (1 - y.values[i] * y.values[i]) }
        }
      ))
    return y
  }

  private func softmax(_ a: Matrix, causal: Bool) -> Matrix {
    let y = Matrix(a.rows, a.cols)
    let scale = causal ? 1 / sqrt(Double(width)) : 1
    for row in 0..<a.rows {
      let base = row * a.cols
      let range = base..<(base + (causal ? row + 1 : a.cols))
      let peak = a.values[range].max()!
      var total = 0.0
      for i in range {
        let v = exp((a.values[i] - peak) * scale)
        total += v
        y.values[i] = v
      }
      for i in range { y.values[i] /= total }
    }
    backward.append(
      (
        module,
        causal ? "Attention · masked softmax gradient" : "Softmax gradient",
        {
          for row in 0..<a.rows {
            let base = row * a.cols
            let range = base..<(base + (causal ? row + 1 : a.cols))
            var dot = 0.0
            for i in range { dot += y.grad[i] * y.values[i] }
            for i in range { a.grad[i] += scale * y.values[i] * (y.grad[i] - dot) }
          }
        }
      ))
    return y
  }

  private func forward() -> Double {
    backward.removeAll(keepingCapacity: true)
    for m in parameters { m.grad = .init(repeating: 0, count: m.values.count) }
    let p = parameters
    module = "Embedding"
    defer { module = "" }
    let x = timed("Token + position embeddings") {
      add(gather(p[0], inputs), gather(p[1], positions))
    }
    module = "Attention"
    let h = timed("LayerNorm") { normalize(x) }
    let attended = timed("Causal Attention") {
      let q = multiply(h, p[2], "Q")
      let k = multiply(h, p[3], "K")
      let v = multiply(h, p[4], "V")
      let scores = multiply(q, k, "QKᵀ", transpose: true)
      let weights = timed("Masked softmax") { softmax(scores, causal: true) }
      return multiply(multiply(weights, v, "AV"), p[5], "Projection")
    }
    let residual = add(x, attended)
    module = "FFN"
    let ff = timed("MLP") {
      let transformed = multiply(normalize(residual), p[6], "FFN up")
      return multiply(activate(transformed), p[7], "FFN down")
    }
    let hidden = add(residual, ff)
    module = "Head"
    let logits = multiply(normalize(hidden), p[8], "Readout")
    return timed("Next token cross entropy") {
      let prob = softmax(logits, causal: false)
      var loss = 0.0
      for row in inputs.indices {
        let i = row * prob.cols + ids[row + 1]
        loss -= log(prob.values[i])
        prob.grad[i] = -1 / (Double(inputs.count) * prob.values[i])
      }
      return loss / Double(inputs.count)
    }
  }

  private func gradients() {
    for (component, name, operation) in backward.reversed() {
      module = component
      timed(name, "cpu_op", operation)
    }
    module = ""
    backward.removeAll(keepingCapacity: true)
  }

  private func adam(_ step: Int) {
    let bias1 = 1 - pow(0.9, Double(step))
    let bias2 = 1 - pow(0.999, Double(step))
    for (j, m) in parameters.enumerated() {
      for i in m.values.indices {
        let g = m.grad[i]
        velocity[j][i] = 0.9 * velocity[j][i] + 0.1 * g
        variance[j][i] = 0.999 * variance[j][i] + 0.001 * g * g
        m.values[i] -= 0.006 * (velocity[j][i] / bias1) / (sqrt(variance[j][i] / bias2) + 1e-8)
      }
    }
  }

  func run() -> Object {
    origin = DispatchTime.now().uptimeNanoseconds
    var losses = [Double]()
    for step in 1...3 {
      stepIndex = step
      timed("Training Step \(step)", "user_annotation") {
        let loss = timed("Forward", "user_annotation") { forward() }
        losses.append(loss)
        timed("Backward", "user_annotation") { gradients() }
        timed("Optimizer Step", "user_annotation") { adam(step) }
      }
    }
    return [
      "traceEvents": events, "losses": losses,
      "parameters": parameters.reduce(0) { $0 + $1.values.count },
      "tokens": inputs.count, "width": width,
    ]
  }

  #if TRAINING_TEST
    func checkGradients() -> Double {
      _ = forward()
      gradients()
      var error = 0.0
      let analytic = parameters.map { $0.grad }
      for (j, m) in parameters.enumerated() {
        for i in m.values.indices {
          let saved = m.values[i]
          let delta = 1e-5
          m.values[i] = saved + delta
          let plus = forward()
          m.values[i] = saved - delta
          let minus = forward()
          m.values[i] = saved
          error = max(error, abs(analytic[j][i] - (plus - minus) / (2 * delta)))
        }
      }
      return error
    }
  #endif
}
