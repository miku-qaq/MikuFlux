#if QA
import AppKit
import WebKit

// This process handles every bridge message here, including ignoring config,
// so neither the alias collector nor the database is touched during this phase.
enum JobDesktop {
  static let enabled = ProcessInfo.processInfo.environment["MF_QA_JOB"] == "1"
  static let host = "job-fixture.invalid"
  static let end = 1_790_000_000_000
  typealias Object = [String: Any]

  static func receive(_ type: String, _ data: Object, send: (Object) -> Void) {
    switch type {
    case "ready":
      send(["type": "aliases", "aliases": [host]])
    case "recent":
      send(["type": "recent", "host": host, "ts": end])
    case "history":
      guard data["host"] as? String == host, let id = data["id"] as? Int,
        data["end"] as? Int == end else { return }
      let lines = (0...2).map { i -> String in
        let ts = end - (2 - i) * 1000
        let gpu: Object = [
          "index": 2, "vendor": "NVIDIA", "name": "QA GPU", "uuid": "fixture-2",
          "util": 91, "memUsed": 4000, "memTotal": 12000, "memUtil": 34,
          "temp": 67, "power": 111, "powerLimit": 188, "clock": 1000, "memClock": 2000,
          "ecc": 0, "rx": 50, "tx": 60, "nvRx": NSNull(), "nvTx": NSNull(),
        ]
        let step = 5 + 3 * i
        let series: [Object] = (1...step).map {
          ["step": $0, "loss": Double(12 - $0) / 4, "lr": 0.0001]
        }
        let observation: Object = [
          "scope": "owner", "started": 44, "sm": 35 + i, "smAt": ts - 300, "mem": 9,
          "step": step, "loss": Double(12 - step) / 4, "lr": 0.0001,
          "output": "file", "logAt": ts - 200, "series": series,
        ]
        let process: Object = [
          "gpu": 2, "pid": 42, "name": "python", "user": "fixture", "memory": 3456,
          "elapsed": 120 + i, "framework": "pytorch-autograd", "command": NSNull(),
          "observation": observation,
        ]
        let row: Object = [
          "host": host, "ts": ts, "remoteTs": ts, "gpus": [gpu], "processes": [process],
          "interval": 1, "links": [], "system": NSNull(), "source": "fixture", "user": "fixture",
        ]
        return String(decoding: try! JSONSerialization.data(withJSONObject: row), as: UTF8.self)
      }
      send(["type": "history", "id": id, "host": host, "lines": lines, "done": true])
    case "connect", "traceStart":
      print("FAIL job QA attempted a remote operation")
      exit(1)
    default: break
    }
  }

  private static var unavailable: Bool {
    guard let state = CGSessionCopyCurrentDictionary() as? Object else { return true }
    return state["CGSSessionScreenIsLocked"] as? Bool == true
      || state["kCGSessionOnConsoleKey"] as? Bool == false
  }

  @MainActor static func verify(_ window: NSWindow, _ web: WKWebView, _ root: URL) async {
    func checkSession() {
      if unavailable {
        print("SKIP native job snapshots · screen locked or no active console session")
        fflush(stdout)
        exit(0)
      }
    }
    func require(_ ok: Bool, _ message: String) throws {
      guard ok else { throw NSError(domain: "JobDesktop", code: 1,
        userInfo: [NSLocalizedDescriptionKey: message]) }
    }
    func wait(_ ms: Int) async throws { try await Task.sleep(for: .milliseconds(ms)) }
    @MainActor func expect(_ js: String) async throws {
      for _ in 0..<60 {
        checkSession()
        if try await web.evaluateJavaScript(js) as? Bool == true { return }
        try await wait(125)
      }
      try require(false, "Timed out: " + js)
    }
    @MainActor func click(_ selector: String) async throws {
      try await expect("!!document.querySelector('\(selector)')")
      _ = try await web.evaluateJavaScript("document.querySelector('\(selector)').click()")
    }

    // Only the central portion of the actual WKWebView compositor output.
    // Neither DOM labels nor an intact but unpresented WebGL buffer can pass.
    @MainActor func capture(_ name: String, _ mode: String) async throws -> [Int] {
      try await wait(850)
      try await expect("""
        !document.hidden && !!document.querySelector('.measured.historical')
        && ['已暂停','Paused'].includes(document.querySelector('.live-indicator')?.innerText)
        && document.querySelector('.mf-job-scene')?.dataset.view === '\(mode)'
        && document.querySelector('.mf-js-process strong')?.textContent === '37%'
        && document.querySelector('.mf-js-device strong')?.textContent === '91%'
        && !document.querySelector('.demo, .host .online, .mf-js-error')
        """)
      let box = try await web.evaluateJavaScript("""
        (()=>{const r = document.querySelector('.mf-js-canvas canvas').getBoundingClientRect()
          return [r.x,r.y,r.width,r.height]})()
        """) as? [Double]
      guard let box, box.count == 4, box[2] > 200, box[3] > 150 else {
        throw CocoaError(.coderInvalidValue)
      }
      let config = WKSnapshotConfiguration()
      config.rect = CGRect(x: box[0], y: box[1], width: box[2], height: box[3])
        .insetBy(dx: box[2] * 0.23, dy: box[3] * 0.21).integral
      let image = try await web.takeSnapshot(configuration: config)
      guard let tiff = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
        let png = bitmap.representation(using: .png, properties: [:])
      else { throw CocoaError(.fileReadCorruptFile) }
      try png.write(to: root.appendingPathComponent("job-\(name).png"), options: .atomic)
      var bright = 0, dark = 0, cyan = 0, pixels = [Int]()
      for y in 0..<64 {
        for x in 0..<64 {
          guard let c = bitmap.colorAt(x: x * bitmap.pixelsWide / 64, y: y * bitmap.pixelsHigh / 64)?
            .usingColorSpace(.sRGB) else { throw CocoaError(.coderInvalidValue) }
          let r = Int(c.redComponent * 255), g = Int(c.greenComponent * 255)
          let b = Int(c.blueComponent * 255)
          if g > 150 { bright += 1 }
          if g < 95 { dark += 1 }
          if g > 110 && min(g, b) - r > 45 { cyan += 1 }
          pixels.append(g)
        }
      }
      print("job \(name) SM=37% GPU=91% bright=\(bright) dark=\(dark) cyan=\(cyan)/4096")
      try require(bright > 70 && dark > 100 && cyan > 50, "blank or low contrast: " + name)
      return pixels
    }
    do {
      checkSession()
      window.setContentSize(NSSize(width: 1440, height: 900))
      window.center()
      try await expect("!!document.querySelector('.mf-js-canvas canvas')")
      try await expect("""
        document.querySelectorAll('.jsh-dot').length === 11 &&
        document.querySelectorAll('.jt-loss .jt-point').length === 3 &&
        document.querySelector('.jsh-plot')?.getAttribute('aria-valuenow') === '11'
        """)
      _ = try await web.evaluateJavaScript("""
        document.querySelector('.jsh-plot').dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowLeft',bubbles:true}))
        """)
      try await expect("""
        document.querySelector('.jsh-current [data-field=step]')?.textContent === '10' &&
        document.querySelector('.jsh-current [data-field=loss]')?.textContent === '0.5' &&
        document.querySelector('.jt-log strong')?.textContent.includes('Step 11') &&
        document.querySelector('.mf-js-process strong')?.textContent === '37%'
        """)
      _ = try await web.evaluateJavaScript("""
        document.querySelector('.jsh-plot').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}))
        """)
      try await expect("document.querySelector('.jsh-plot')?.getAttribute('aria-valuenow') === '11'")
      print("PASS native log steps, loss inspection and independent hardware cursor")
      let paused = try await capture("paused", "iso")
      try await click(".mf-js-presets button")
      let front = try await capture("front", "front")
      try require(zip(paused, front).filter { abs($0 - $1) > 30 }.count > 300, "camera did not move")
      window.orderOut(nil)
      try await expect("document.hidden")
      try await wait(400)
      window.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
      try await expect("!document.hidden")
      _ = try await capture("restored", "front")
      try await click("[data-page=process]")
      try await expect("!document.querySelector('.mf-js-canvas canvas')")
      try await click(".vx-procs tr[data-pid=\"42\"][data-gpu=\"2\"] .vp-job")
      _ = try await capture("returned", "iso")
      checkSession()
      print("PASS native paused job, 3D camera, hide/restore and return from processes")
      fflush(stdout)
      NSApp.terminate(nil)
    } catch {
      checkSession()
      print("FAIL native job snapshots · " + error.localizedDescription)
      exit(1)
    }
  }
}
#endif
