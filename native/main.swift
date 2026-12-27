import AppKit
import UniformTypeIdentifiers
import UserNotifications
import WebKit

private enum AppearanceMode: String {
  case system, light, dark

  static let key = "MikuFluxAppearance"
  var override: NSAppearance? {
    switch self {
    case .system: return nil
    case .light: return NSAppearance(named: .aqua)
    case .dark: return NSAppearance(named: .darkAqua)
    }
  }
}

final class Assets: NSObject, WKURLSchemeHandler {
  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    guard let url = task.request.url, url.host == "app",
      let root = Bundle.main.resourceURL?.appendingPathComponent("ui")
    else {
      task.didFailWithError(URLError(.badURL))
      return
    }
    let file = root.appendingPathComponent(url.path).standardizedFileURL
    guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else {
      task.didFailWithError(URLError(.fileDoesNotExist))
      return
    }
    let mime = [
      "html": "text/html", "js": "application/javascript", "css": "text/css",
      "svg": "image/svg+xml", "png": "image/png",
    ][file.pathExtension]
    task.didReceive(
      URLResponse(
        url: url, mimeType: mime, expectedContentLength: data.count, textEncodingName: "utf-8"))
    task.didReceive(data)
    task.didFinish()
  }
  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

final class Delegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKUIDelegate,
  WKNavigationDelegate, NSWindowDelegate, UNUserNotificationCenterDelegate
{
  typealias Object = [String: Any]
  private var window: NSWindow!
  private var web: WKWebView!
  private var item: NSStatusItem!
  private var info = NSMenuItem()
  private var background = false
  private let storage = DispatchQueue(label: "MikuFlux.history", qos: .utility)
  private var db: Store?
  private var historyRequest: Progress?
  private var trainingActive = false
  private var current = "MikuFlux"
  private var lang = "zh"
  private var appearanceMode =
    AppearanceMode(rawValue: UserDefaults.standard.string(forKey: AppearanceMode.key) ?? "")
    ?? .system
  private var systemAppearance: String?
  private var appearanceObserver: NSKeyValueObservation?
  private var appearanceBootstrap: WKUserScript?
  private lazy var stream = TraceStream(
    probe: Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/trace_stream.py"),
    emit: { [weak self] e in self?.send(e) })
  private lazy var collector = Collector { [weak self] event in
    guard let self else { return }
    if let sample = event["sample"] as? Object {
      self.withStore { try $0.append(sample) }
    }
    self.send(event)
  }
  private func withStore(failure: (() -> Void)? = nil, _ work: @escaping (Store) throws -> Void) {
    storage.async { [self] in
      do {
        if db == nil {
          let root = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil,
            create: true)
          #if QA
            let directory = "MikuFluxQA"
          #else
            let directory = "MikuFlux"
          #endif
          db = try Store(url: root.appendingPathComponent(directory + "/samples.sqlite"))
        }
        if let db { try work(db) }
      } catch {
        if let failure { failure() }
        else { send(["type": "warning", "message": "SQLite · " + error.localizedDescription]) }
      }
    }
  }
  // One outstanding WebKit message per query. A long history cannot fill
  // the main queue with every JSON batch before the UI has decoded page one.
  private func sendHistory(_ request: Progress, host: String, id: Int, start: Int, end: Int) {
    let failed: () -> Void = { [weak self] in
      guard !request.isCancelled else { return }
      self?.send(["type": "history", "id": id, "host": host, "failed": true])
    }
    withStore(failure: failed) { [weak self] db in
      guard !request.isCancelled else { return }
      let page = try db.page(host: host, start: start, end: end)
      DispatchQueue.main.async { [weak self] in
        guard let self, !request.isCancelled else { return }
        let event: Object = ["type": "history", "id": id, "host": host,
                             "lines": page.lines, "done": page.next == nil]
        self.web.callAsyncJavaScript(
          "window.receive?.(event)", arguments: ["event": event], in: nil, in: .page
        ) { [weak self] result in
          guard let self, !request.isCancelled else { return }
          switch result {
          case .success:
            if let next = page.next {
              self.sendHistory(request, host: host, id: id, start: next, end: end)
            }
          case .failure:
            failed()
          }
        }
      }
    }
  }

  private func send(_ event: Object) {
    DispatchQueue.main.async { [weak self] in
      self?.web?.callAsyncJavaScript(
        "window.receive?.(event)", arguments: ["event": event], in: nil, in: .page,
        completionHandler: nil)
    }
  }
  private func menuItem(_ text: String, _ selector: Selector, _ key: String = "") -> NSMenuItem {
    let it = NSMenuItem(title: text, action: selector, keyEquivalent: key)
    if responds(to: selector) { it.target = self }
    return it
  }
  private func updateMenuAppearance() {
    NSApp.mainMenu?.appearance = window.appearance
    for entry in NSApp.mainMenu?.items ?? [] {
      entry.submenu?.appearance = window.appearance
    }
    // The menu bar status item retains its template image and system appearance.
  }
  private func updateAppearance() {
    // Always read the app's appearance, even while the window has an explicit override.
    let system =
      NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
      ? "dark" : "light"
    let previous = systemAppearance
    systemAppearance = system
    let dark = appearanceMode == .dark || (appearanceMode == .system && system == "dark")
    let fill =
      dark
      ? NSColor(srgbRed: 11 / 255, green: 14 / 255, blue: 18 / 255, alpha: 1)
      : NSColor(srgbRed: 245 / 255, green: 247 / 255, blue: 249 / 255, alpha: 1)
    window.appearance = appearanceMode.override
    web.appearance = window.appearance
    window.backgroundColor = fill
    web.underPageBackgroundColor = fill
    updateMenuAppearance()

    // Seed the document before HTML parsing, including a Web Content process reload.
    // Only validated enum values and the two AppKit-derived names enter this source.
    let mode = appearanceMode.rawValue
    let source = "window.__mfAppearance = { mode: '\(mode)', system: '\(system)' };"
    guard source != appearanceBootstrap?.source else { return }
    let controller = web.configuration.userContentController
    let others = controller.userScripts.filter { $0.source != appearanceBootstrap?.source }
    let script = WKUserScript(
      source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    controller.removeAllUserScripts()
    controller.addUserScript(script)
    for other in others { controller.addUserScript(other) }
    appearanceBootstrap = script
    if let previous {
      web.callAsyncJavaScript(
        """
        window.__mfAppearance = { mode, system };
        if (notify) window.dispatchEvent(new CustomEvent('mikuflux-appearance', { detail: system }));
        """,
        arguments: ["mode": mode, "system": system, "notify": previous != system],
        in: nil, in: .page, completionHandler: nil)
    }
  }
  func applicationDidFinishLaunching(_ notification: Notification) {
    let config = WKWebViewConfiguration()
    config.setURLSchemeHandler(Assets(), forURLScheme: "mikuflux")
    config.userContentController.add(self, name: "desktop")
    config.preferences.inactiveSchedulingPolicy = .none
    config.suppressesIncrementalRendering = true
    web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = self
    web.uiDelegate = self
    // Show the matching window background until the initial document has loaded.
    web.alphaValue = 0
    let screen = NSScreen.main?.visibleFrame.size ?? CGSize(width: 1440, height: 900)
    let width = min(1440, screen.width)
    let height = min(900, screen.height)
    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: width, height: height),
      styleMask: [.titled, .fullSizeContentView, .closable, .resizable, .miniaturizable],
      backing: .buffered, defer: false)
    window.title = "MikuFlux"
    window.titlebarAppearsTransparent = true
    window.titleVisibility = .hidden
    window.titlebarSeparatorStyle = .none
    window.minSize = NSSize(width: 760, height: 540)
    window.isReleasedWhenClosed = false
    window.delegate = self
    window.contentView = web
    updateAppearance()
    appearanceObserver = NSApp.observe(\.effectiveAppearance) { [weak self] _, _ in
      DispatchQueue.main.async { [weak self] in self?.updateAppearance() }
    }
    window.center()
    window.setFrameAutosaveName("MikuFlux")
    item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    let image = NSImage(contentsOf: Bundle.main.resourceURL!.appendingPathComponent("Menu.png"))
    image?.size = NSSize(width: 18, height: 18)
    image?.isTemplate = true
    item.button?.image = image
    item.button?.imagePosition = .imageLeading
    item.button?.font = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .medium)
    menus()
    UNUserNotificationCenter.current().delegate = self
    show()
    web.load(URLRequest(url: URL(string: "mikuflux://app/index.html")!))
  }
  private func menus() {
    let en = lang == "en"
    let bar = NSMenu()
    let appMenu = NSMenu()
    let edit = NSMenu()
    let view = NSMenu()
    bar.addItem(withTitle: "MikuFlux", action: nil, keyEquivalent: "").submenu = appMenu
    appMenu.addItem(menuItem(en ? "About MikuFlux" : "关于 MikuFlux", #selector(about)))
    appMenu.addItem(menuItem(en ? "Settings…" : "设置…", #selector(settings), ","))
    appMenu.addItem(.separator())
    appMenu.addItem(
      menuItem(en ? "Hide MikuFlux" : "隐藏 MikuFlux", #selector(NSApplication.hide(_:)), "h"))
    appMenu.addItem(
      menuItem(en ? "Quit MikuFlux" : "退出 MikuFlux", #selector(NSApplication.terminate(_:)), "q"))
    bar.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = edit
    for (name, key, sel) in [
      ("Copy", "c", "copy:"), ("Cut", "x", "cut:"), ("Paste", "v", "paste:"),
      ("Select All", "a", "selectAll:"), ("Undo", "z", "undo:"),
    ] {
      edit.addItem(menuItem(name, NSSelectorFromString(sel), key))
    }
    bar.addItem(withTitle: "Window", action: nil, keyEquivalent: "").submenu = view
    view.addItem(menuItem(en ? "Close" : "关闭", #selector(NSWindow.performClose(_:)), "w"))
    view.addItem(menuItem(en ? "Minimize" : "最小化", #selector(NSWindow.performMiniaturize(_:)), "m"))
    let full = menuItem(
      en ? "Toggle Full Screen" : "切换全屏", #selector(NSWindow.toggleFullScreen(_:)), "f")
    full.keyEquivalentModifierMask = [.control, .command]
    view.addItem(full)
    NSApp.mainMenu = bar
    updateMenuAppearance()
    let m = NSMenu()
    info = NSMenuItem(title: current, action: nil, keyEquivalent: "")
    m.addItem(info)
    m.addItem(.separator())
    m.addItem(menuItem(en ? "Show MikuFlux" : "显示 MikuFlux", #selector(show)))
    m.addItem(menuItem(en ? "Settings…" : "设置…", #selector(settings)))
    m.addItem(menuItem(en ? "Quit" : "退出", #selector(NSApplication.terminate(_:))))
    item.menu = m
  }
  @objc private func about() {
    NSApp.orderFrontStandardAboutPanel(nil)
    if let panel = NSApp.keyWindow, panel !== window, panel.sheetParent == nil {
      panel.appearanceSource = window
    }
  }
  @objc private func show() {
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }
  @objc private func settings() {
    show()
    send(["type": "settings"])
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    show()
    return true
  }
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    if background { sender.orderOut(nil) } else { NSApp.terminate(nil) }
    return false
  }
  func windowDidChangeOcclusionState(_ notification: Notification) {
    send(["type": "visible", "value": window.occlusionState.contains(.visible)])
  }
  func applicationWillTerminate(_ notification: Notification) {
    appearanceObserver?.invalidate()
    historyRequest?.cancel()
    stream.stop()
    collector.stopAll()
    storage.sync { db = nil }
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    stream.stop()
    collector.stopAll()
    webView.reload()
  }
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    decisionHandler(
      action.request.url?.absoluteString == "mikuflux://app/index.html" ? .allow : .cancel)
  }
  func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
  ) {
    let panel = NSOpenPanel()
    panel.appearanceSource = window
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.beginSheetModal(for: window) { result in
      completionHandler(result == .OK ? panel.urls : nil)
    }
  }
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .sound])
  }
  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.host == "app",
      let data = message.body as? Object, let type = data["type"] as? String
    else { return }
    let host = data["host"] as? String ?? ""
    #if QA
      if JobDesktop.enabled {
        JobDesktop.receive(type, data, send: send)
        return
      }
    #endif
    switch type {
    case "ready":
      send(["type": "aliases", "aliases": collector.aliases()])
    case "traceStart":
      guard let id = data["id"] as? Int, id > 0 else { return }
      stream.start(host: host, id: id)
    case "traceStop": stream.stop()
    case "trainLocal":
      // A fixed-size, opt-in run. No user code or remote commands.
      guard !trainingActive, let request = data["id"] as? Int else { return }
      trainingActive = true
      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        let result = LocalTraining().run()
        DispatchQueue.main.async { [weak self] in
          self?.trainingActive = false
          self?.send(["type": "training", "id": request, "result": result])
        }
      }
    case "recordings":
      guard let id = data["id"] as? Int else { return }
      let now = Int(Date().timeIntervalSince1970 * 1000)
      let end = min(now, data["through"] as? Int ?? now)
      let hours = min(720, max(1, data["hours"] as? Int ?? 24))
      guard collector.aliases().contains(host) else {
        send(["type": "recordings", "host": host, "id": id, "windows": [], "more": false])
        return
      }
      withStore { [weak self] db in
        let page = try db.recordings(host: host, since: now - hours * 3_600_000, through: end)
        let windows = page.windows.map { ["start": $0.start, "end": $0.end, "count": $0.count] }
        self?.send(["type": "recordings", "host": host, "id": id, "windows": windows, "more": page.more])
      }
    case "recent":
      let aliases = collector.aliases()
      let now = Int(Date().timeIntervalSince1970 * 1000)
      let hours = min(720, max(1, data["hours"] as? Int ?? 24))
      withStore { [weak self] db in
        if let last = try db.recent(aliases: aliases, since: now - hours * 3_600_000, now: now) {
          self?.send(["type": "recent", "host": last.host, "ts": last.ts])
        }
      }
    case "appearance":
      guard let name = data["mode"] as? String, let mode = AppearanceMode(rawValue: name),
        mode != appearanceMode
      else { return }
      appearanceMode = mode
      UserDefaults.standard.set(name, forKey: AppearanceMode.key)
      updateAppearance()
    case "drag":
      if let event = NSApp.currentEvent,
        event.type == .leftMouseDown || event.type == .leftMouseDragged
      {
        window.performDrag(with: event)
      }
    case "fullscreen": window.toggleFullScreen(nil)
    case "connect": collector.connect(host, interval: data["interval"] as? Int ?? 1, hints: data["jobHints"] as? Bool ?? true)
    case "disconnect": collector.disconnect(host)
    case "config":
      background = data["background"] as? Bool ?? false
      if let l = data["lang"] as? String, l != lang {
        lang = l
        menus()
      }
      withStore { db in
        try db.configure(
          hours: data["hours"] as? Int ?? 24, megabytes: data["mb"] as? Int ?? 512,
          now: Int(Date().timeIntervalSince1970 * 1000))
      }
    case "menu":
      item.button?.title = String((data["text"] as? String ?? "").prefix(32))
      current = String((data["detail"] as? String ?? "").prefix(300))
      info.title = current
      item.button?.toolTip = current
    case "cancelHistory": historyRequest?.cancel()
    case "history":
      guard let start = data["start"] as? Int, let end = data["end"] as? Int,
        let id = data["id"] as? Int
      else { return }
      historyRequest?.cancel()
      let request = Progress(totalUnitCount: 1)
      historyRequest = request
      sendHistory(request, host: host, id: id, start: start, end: end)
    case "authorize":
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) {
        allowed, _ in
        self.send(["type": "permission", "value": allowed])
      }
    case "notify":
      guard let body = data["body"] as? String else { return }
      let c = UNMutableNotificationContent()
      c.title = "MikuFlux · " + host
      c.body = body
      c.sound = .default
      UNUserNotificationCenter.current().add(
        UNNotificationRequest(identifier: UUID().uuidString, content: c, trigger: nil),
        withCompletionHandler: nil)
    case "save", "saveRecorder":
      let text: String
      if type == "saveRecorder" {
        guard let file = Bundle.main.url(forResource: "mikuflux_events", withExtension: "py"),
          let contents = try? String(contentsOf: file, encoding: .utf8)
        else {
          send([
            "type": "warning", "message": lang == "zh" ? "缺少内置记录器" : "Bundled recorder unavailable",
          ])
          return
        }
        text = contents
      } else {
        guard let contents = data["text"] as? String else { return }
        text = contents
      }
      let panel = NSSavePanel()
      panel.appearanceSource = window
      if type == "saveRecorder" {
        panel.nameFieldStringValue = "mikuflux_events.py"
      } else if data["stream"] as? Bool == true {
        panel.nameFieldStringValue = data["combined"] as? Bool == true ? "MikuFlux-joint.trace.json" : "MikuFlux-stream.trace.json"
      } else if data["training"] as? Bool == true {
        panel.nameFieldStringValue = "MikuFlux-CPU.trace.json"
      } else {
        panel.nameFieldStringValue =
          "MikuFlux-" + (data["demo"] as? Bool == true ? "DEMO-" : "")
          + String(Int(Date().timeIntervalSince1970))
          + (data["format"] as? String == "csv" ? ".csv" : ".json")
      }
      panel.beginSheetModal(for: window) { result in
        if result == .OK, let url = panel.url {
          do { try text.write(to: url, atomically: true, encoding: .utf8) } catch {
            self.send(["type": "warning", "message": error.localizedDescription])
          }
        }
      }
    default: break
    }
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    webView.alphaValue = 1
    #if QA
      verify(window, webView)
    #endif
  }
}
let app = NSApplication.shared
let delegate = Delegate()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
