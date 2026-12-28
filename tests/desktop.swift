import AppKit
import WebKit

// Compiled only into the separate QA application. No action here selects a real host.
func verify(_ window: NSWindow, _ web: WKWebView) {
  Task { @MainActor in
    let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
      .appendingPathComponent("build/qa")
    try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    if JobDesktop.enabled {
      await JobDesktop.verify(window, web, root)
      return
    }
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
    guard startsMeasured as? Bool == true else {
      print("FAIL · unexpected startup source")
      exit(1)
    }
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
    await run("document.querySelector('[data-page=trace]').click()")
    for _ in 0..<40 {
      if (try? await web.evaluateJavaScript("!!document.querySelector('.local-train')")) as? Bool
        == true
      {
        break
      }
      await wait(0.1)
    }
    await run("document.querySelector('.local-train').click()")
    var trained = false
    for _ in 0..<80 {
      let ready = try? await web.evaluateJavaScript(
        """
        (() => {
          const losses = Array.from(document.querySelectorAll('.trace-loss b'), b => +b.textContent)
          return losses.length === 3 && losses[0] > losses[1] && losses[1] > losses[2]
            && !!document.querySelector('.tp-graph') && document.querySelectorAll('.tp-phase').length === 3
            && !document.querySelector('.host .online, .demo') && !window.qaErrors.length
        })()
        """)
      if ready as? Bool == true {
        trained = true
        break
      }
      await wait(0.1)
    }
    log +=
      "\(trained ? "PASS" : "FAIL") · native CPU training, loss and trace playback without SSH\n"
    if !trained { failures += 1 }
    await run("document.querySelector('.tp-phase')?.click()")
    await snap("training")
    // Exercise the WKWebView file-input path with in-memory test files, without
    // opening the native picker or granting access to user files.
    await run(
      """
      (() => {
        const input = document.querySelector('.vx-trace input[type=file]')
        const dt = new DataTransfer()
        for (let rank = 0; rank < 2; rank++) {
          const traceEvents = [{ph:'X',cat:'kernel',name:'GEMM',pid:1,tid:2,
            ts:rank*100000,dur:100,args:{device:rank,rank}}]
          dt.items.add(new File([JSON.stringify({traceEvents})], rank+'.json',
            {type:'application/json'}))
        }
        input.files = dt.files
        input.dispatchEvent(new Event('change', {bubbles:true}))
      })()
      """)
    var imported = false
    for _ in 0..<50 {
      let ready = try? await web.evaluateJavaScript(
        "document.querySelectorAll('.trace-files tbody tr').length===2 && !window.qaErrors.length"
      )
      if ready as? Bool == true {
        imported = true
        break
      }
      await wait(0.1)
    }
    log += "\(imported ? "PASS" : "FAIL") · two offline files in WKWebView\n"
    if !imported {
      failures += 1
      await run(
        "JSON.stringify([window.qaErrors,document.querySelector('.vx-file-error')?.textContent])")
    }
    await run("document.querySelector('.vx-source button').click()")
    await wait(0.15)
    await run("document.querySelector('.moe-replay').click()")
    // Module loading and the sidebar transition can finish on different frames.
    var recorded = false
    for _ in 0..<40 {
      let check = try? await web.evaluateJavaScript(
        """
        document.querySelectorAll('.fr-arcs g').length === 8
        && document.querySelectorAll('.fr-targets > div').length === 4
        && document.querySelector('.fr-key strong')?.textContent === '128'
        && document.querySelector('nav [aria-current="page"]')?.dataset.page === 'trace'
        && getComputedStyle(document.querySelector('nav [data-page="trace"]')).backgroundColor
          !== getComputedStyle(document.querySelector('nav [data-page="overview"]')).backgroundColor
        && document.querySelectorAll('.mf-trace-slot').length === 2
        && !document.querySelector('.host .online, .demo') && !window.qaErrors.length
        """)
      if check as? Bool == true {
        recorded = true
        break
      }
      await wait(0.1)
    }
    if !recorded { failures += 1 }
    log += "\(recorded ? "PASS" : "FAIL") · measured two-rank MoE replay without SSH\n"
    await snap("moe")
    for kind in ["PP", "TP"] {
      await run(
        """
        (() => {
          const select = document.querySelector('.lab-example')
          select.value = '\(kind)'
          select.dispatchEvent(new Event('change', {bubbles:true}))
        })()
        """)
      var ready = false
      for _ in 0..<40 {
        let check = try? await web.evaluateJavaScript(
          """
          document.querySelector('.ps-title')?.textContent.includes('\(kind)')
          && document.querySelectorAll('.ps-call').length > 1
          && document.querySelectorAll('.mf-trace-slot').length === 2
          && !document.querySelector('.host .online, .demo') && !window.qaErrors.length
          """)
        if check as? Bool == true {
          ready = true
          break
        }
        await wait(0.1)
      }
      if !ready { failures += 1 }
      log += "\(ready ? "PASS" : "FAIL") · measured \(kind) schedule in WKWebView\n"
      await snap(kind.lowercased())
    }
    // A fabricated physical ID and two disjoint step markers in one offline
    // file. Neither importing nor inspecting a step may start monitoring.
    await run(
      """
      (() => {
        const input = document.querySelector('.vx-trace input[type=file]')
        const dt = new DataTransfer()
        const uuid = 'GPU-' + '01234567-89ab-cdef-0123-456789abcdef'
        const remoteTs = 1790000000000
        const gpus = [{index:2,vendor:'NVIDIA',name:'Fixture',uuid,util:39,
          memUsed:100,memTotal:200,memUtil:null,temp:null,power:null,powerLimit:null,
          clock:null,memClock:null,rx:null,tx:null,nvRx:null,nvTx:null,ecc:null}]
        const mikufluxHardware = {version:1,samples:[{remoteTs,interval:1,gpus,links:[]}]}
        const traceEvents = [1,2].flatMap(step =>
          [['Training Step '+step,0,10000],['Forward',100,3000],['Backward',3200,4000],
           ['Optimizer Step',7500,2000]].map(([name,offset,dur]) => ({
              name,ph:'X',pid:1,tid:2,ts:remoteTs*1000+(step-1)*200000+offset,dur,
              args:{device:uuid,rank:0,step}
           })))
        dt.items.add(new File([JSON.stringify({traceEvents,mikufluxHardware})],
          'fixture.trace.json',{type:'application/json'}))
        input.files = dt.files
        input.dispatchEvent(new Event('change', {bubbles:true}))
      })()
      """)
    var joint = false
    for _ in 0..<40 {
      let ready = try? await web.evaluateJavaScript(
        """
        !!document.querySelector('.cs-board canvas') && !!document.querySelector('.tp-single')
        && document.querySelector('.cs-match')?.textContent.includes('GPU 2')
        && document.querySelector('.cs-match strong')?.textContent === '39%'
        && !!document.querySelector('.tp-skip') && !window.qaErrors.length
        """)
      if ready as? Bool == true {
        await run("document.querySelector('.tp-single').click()")
        await wait(0.25)
        let focused = try? await web.evaluateJavaScript(
          """
          document.querySelector('.tp-graph')?.getAttribute('aria-valuemax') === '10000'
          && document.querySelectorAll('.tp-phase').length === 3
          && !document.querySelector('.host .online, .demo') && !window.qaErrors.length
          """)
        joint = focused as? Bool == true
        break
      }
      await wait(0.1)
    }
    if !joint { failures += 1 }
    log += "\(joint ? "PASS" : "FAIL") · offline hardware, GPU identity and single-step review\n"
    await snap("joint")
    try? log.write(
      to: root.appendingPathComponent("results.txt"), atomically: true, encoding: .utf8)
    print(log)
    if failures > 0 { exit(1) }
    NSApp.terminate(nil)
  }
}
