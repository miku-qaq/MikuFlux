import AppKit
import WebKit

// Compiled only into the separate QA application. No action here selects a real host.
func verify(_ window: NSWindow, _ web: WKWebView) {
  Task { @MainActor in
    let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
      .appendingPathComponent("build/qa")
    try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    var log = ""
    var failures = 0
    func wait(_ seconds: Double) async { try? await Task.sleep(nanoseconds: UInt64(seconds * 1e9)) }
    func run(_ js: String) async {
      do {
        let r = try await web.evaluateJavaScript(js)
        if let r { log += "\(r)\n" }
      } catch {
        failures += 1
        log += error.localizedDescription + "\n"
      }
    }
    @MainActor func checkAppearance(_ mode: String, _ theme: String) async {
      let js = """
        [window.__mfAppearance.mode, document.documentElement.dataset.appearance,
         document.documentElement.dataset.theme, getComputedStyle(document.documentElement).colorScheme,
         window.__mfAppearance.system].join('/')
        """
      let system =
        NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        ? "dark" : "light"
      let target = [mode, mode, theme, theme, system].joined(separator: "/")
      var observed = ""
      for _ in 0..<30 {
        await wait(0.1)
        observed = (try? await web.evaluateJavaScript(js)) as? String ?? "missing"
        if observed == target { break }
      }
      let expected: NSAppearance.Name = theme == "dark" ? .darkAqua : .aqua
      let nativeOK =
        window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == expected
        && web.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == expected
        && ((window.appearance == nil) == (mode == "system"))
        && window.backgroundColor == web.underPageBackgroundColor
        && ((window.backgroundColor.usingColorSpace(.sRGB)?.redComponent ?? -1) > 0.5)
          == (theme == "light")
      let saved = UserDefaults.standard.string(forKey: "MikuFluxAppearance") ?? "system"
      let ok = observed == target && nativeOK && saved == mode
      log +=
        "appearance \(ok ? "PASS" : "FAIL") expected=\(target) observed=\(observed) native=\(nativeOK) saved=\(saved)\n"
      if !ok { failures += 1 }
    }
    func choose(_ mode: String) async {
      await run(
        "void ((input) => { input.focus(); input.click() })(document.querySelector('input[name=appearance][value=\(mode)]'))"
      )
    }
    func snap(_ name: String, performance: Bool = false) async {
      await wait(performance ? 2.2 : 0.9)
      if performance {
        for _ in 0..<4 {
          await wait(1.35)
          await run("document.querySelector('.fps')?.textContent")
        }
      }
      log += name + " "
      await run(
        """
        JSON.stringify({w:innerWidth,h:innerHeight,dpr:devicePixelRatio,webgl2:!!document.querySelector('canvas')?.getContext('webgl2'),
        fps:document.querySelector('.fps')?.innerText,alerts:document.querySelector('[role=alert]')?.innerText,
        errors:window.qaErrors, focus:document.hasFocus(), dsize:document.querySelector('canvas')?.width,selected:document.querySelector('.gpu-title')?.innerText})
        """)
      do {
        let shot = try await web.takeSnapshot(configuration: nil)
        if let data = shot.tiffRepresentation,
          let png = NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:])
        {
          try png.write(to: root.appendingPathComponent(name + ".png"))
        }
      } catch {
        failures += 1
        log += error.localizedDescription
      }
      try? log.write(
        to: root.appendingPathComponent("results.txt"), atomically: true, encoding: .utf8)
    }
    await run(
      "window.qaErrors=[];window.addEventListener('error',e=>qaErrors.push(e.message));void 0")
    window.setContentSize(NSSize(width: 1440, height: 900))
    window.center()
    await wait(0.5)
    let initial = UserDefaults.standard.string(forKey: "MikuFluxAppearance") ?? "system"
    let os =
      NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? "dark" : "light"
    let environment = ProcessInfo.processInfo.environment
    let expected = environment["MF_QA_EXPECT"] ?? initial
    await checkAppearance(expected, expected == "system" ? os : expected)
    if let save = environment["MF_QA_SAVE"] {
      await run("document.querySelector('[data-prefs]').click()")
      await choose(save)
      await checkAppearance(save, save == "system" ? os : save)
      print(log)
      if failures > 0 { exit(1) }
      NSApp.terminate(nil)
      return
    }
    let startsMeasured = try? await web.evaluateJavaScript(
      "!!document.querySelector('.overview') && !document.querySelector('.demo') && !document.querySelector('.host .online')"
    )
    guard startsMeasured as? Bool == true else { print("FAIL · unexpected startup source"); exit(1) }
    log += "PASS · desktop opened offline without DEMO or SSH login\n"
    await run("document.querySelector('.mode').click()")
    await wait(0.5)
    await run("document.querySelector('[data-prefs]').click()")
    await choose("system")
    NSApp.appearance = NSAppearance(named: .aqua)
    await checkAppearance("system", "light")
    NSApp.appearance = NSAppearance(named: .darkAqua)
    await checkAppearance("system", "dark")
    await choose("light")
    await checkAppearance("light", "light")
    await snap("settings-light")
    await run("document.querySelector('.modal header button').click()")
    await snap("desktop-light", performance: true)
    await run("document.querySelector('[data-page=gpu]').click()")
    await snap("monitor-light")
    await run("document.querySelector('[data-page=twin]').click()")
    await run("document.querySelector('[data-prefs]').click()")
    await choose("dark")
    NSApp.appearance = NSAppearance(named: .aqua)
    await checkAppearance("dark", "dark")
    await snap("settings-dark")
    await run("document.querySelector('.modal header button').click()")
    await snap("desktop", performance: true)
    await run("document.querySelector('.gpu-title button')?.click()")
    await snap("focus", performance: true)
    await run("document.querySelector('[data-page=gpu]')?.click()")
    await snap("monitor")
    await run("document.querySelector('[data-page=twin]')?.click()")
    await run("document.querySelectorAll('.host')[1]?.click()")
    await snap("eight", performance: true)
    await run("document.querySelector('[data-prefs]').click()")
    await choose("system")
    await checkAppearance("system", "light")
    NSApp.appearance = nil
    await checkAppearance("system", os)
    await run("document.querySelector('.modal header button').click()")
    await run("document.querySelector('.mode')?.click()")
    await wait(0.8)
    await run(
      "JSON.stringify({detected:document.querySelectorAll('.host').length,online:document.querySelectorAll('.host .online').length})"
    )
    try? log.write(
      to: root.appendingPathComponent("results.txt"), atomically: true, encoding: .utf8)
    print(log)
    if failures > 0 { exit(1) }
    NSApp.terminate(nil)
  }
}
