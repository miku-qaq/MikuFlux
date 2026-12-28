import AppKit

/// The application delegate retains this object while its menus are installed.
/// Only MikuFlux commands target it. Text and window actions use the responder chain.
@MainActor
final class ApplicationMenus: NSObject {
  private let english: Bool
  private let about: () -> Void
  private let settings: () -> Void
  private let show: () -> Void
  private let navigate: (String) -> Void
  private var routes: [String: NSMenuItem] = [:]

  init(
    english: Bool, about: @escaping () -> Void, settings: @escaping () -> Void,
    show: @escaping () -> Void, navigate: @escaping (String) -> Void
  ) {
    self.english = english
    self.about = about
    self.settings = settings
    self.show = show
    self.navigate = navigate
  }

  private func title(_ zh: String, _ en: String) -> String { english ? en : zh }

  @discardableResult
  private func add(
    _ menu: NSMenu, _ name: String, _ selector: Selector, _ key: String = "",
    _ modifiers: NSEvent.ModifierFlags = .command, symbol: String? = nil
  ) -> NSMenuItem {
    let entry = menu.addItem(withTitle: name, action: selector, keyEquivalent: key)
    if responds(to: selector) { entry.target = self }
    if !key.isEmpty { entry.keyEquivalentModifierMask = modifiers }
    if let symbol {
      entry.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
    }
    return entry
  }

  func install() {
    let bar = NSMenu()
    func section(_ name: String) -> NSMenu {
      let menu = NSMenu(title: name)
      bar.addItem(withTitle: name, action: nil, keyEquivalent: "").submenu = menu
      return menu
    }

    let app = section("MikuFlux")
    add(app, title("关于 MikuFlux", "About MikuFlux"), #selector(openAbout))
    app.addItem(.separator())
    add(app, title("设置…", "Settings…"), #selector(openSettings), ",", symbol: "gearshape")
    app.addItem(.separator())
    add(app, title("隐藏 MikuFlux", "Hide MikuFlux"), #selector(NSApplication.hide(_:)), "h")
    add(app, title("隐藏其他", "Hide Others"), #selector(NSApplication.hideOtherApplications(_:)),
        "h", [.option, .command])
    add(app, title("全部显示", "Show All"), #selector(NSApplication.unhideAllApplications(_:)))
    app.addItem(.separator())
    add(app, title("退出 MikuFlux", "Quit MikuFlux"), #selector(NSApplication.terminate(_:)), "q")

    let edit = section(title("编辑", "Edit"))
    add(edit, title("撤销", "Undo"), NSSelectorFromString("undo:"), "z")
    add(edit, title("重做", "Redo"), NSSelectorFromString("redo:"), "z", [.shift, .command])
    edit.addItem(.separator())
    add(edit, title("剪切", "Cut"), #selector(NSText.cut(_:)), "x")
    add(edit, title("拷贝", "Copy"), #selector(NSText.copy(_:)), "c")
    add(edit, title("粘贴", "Paste"), #selector(NSText.paste(_:)), "v")
    add(edit, title("粘贴并匹配样式", "Paste and Match Style"), #selector(NSTextView.pasteAsPlainText(_:)),
        "v", [.option, .shift, .command])
    add(edit, title("删除", "Delete"), #selector(NSText.delete(_:)))
    add(edit, title("全选", "Select All"), #selector(NSText.selectAll(_:)), "a")

    let view = section(title("显示", "View"))
    // Only the web app knows the active page and whether recordings are available.
    view.autoenablesItems = false
    let pages = [
      ("overview", "总览", "Overview", "square.grid.2x2"),
      ("twin", "数字孪生", "Digital Twin", "cube"),
      ("gpu", "GPU 监控", "GPU Monitor", "gauge.with.dots.needle.50percent"),
      ("process", "进程", "Processes", "list.bullet.indent"),
      ("timeline", "时间线", "Timeline", "clock"),
      ("trace", "训练追踪", "Training Trace", "point.3.connected.trianglepath.dotted"),
      ("alerts", "告警", "Alerts", "bell"),
    ]
    for (index, (page, zh, en, symbol)) in pages.enumerated() {
      routes[page] = add(view, title(zh, en), #selector(openPage(_:)), String(index + 1), symbol: symbol)
    }
    view.addItem(.separator())
    routes["recordings"] = add(view, title("本地记录…", "Recordings…"), #selector(openPage(_:)),
                               "o", symbol: "clock.arrow.circlepath")
    for (page, entry) in routes { entry.representedObject = page }
    update(page: "overview", demo: false)

    let window = section(title("窗口", "Window"))
    add(window, title("显示主窗口", "Show Main Window"), #selector(showMain), "0", symbol: "macwindow")
    window.addItem(.separator())
    add(window, title("最小化", "Minimize"), #selector(NSWindow.performMiniaturize(_:)), "m")
    add(window, title("缩放", "Zoom"), #selector(NSWindow.performZoom(_:)))
    add(window, title("切换全屏", "Toggle Full Screen"), #selector(NSWindow.toggleFullScreen(_:)),
        "f", [.control, .command])
    window.addItem(.separator())
    add(window, title("关闭窗口", "Close Window"), #selector(NSWindow.performClose(_:)), "w")
    NSApp.mainMenu = bar
  }

  func update(page: String, demo: Bool) {
    for (route, entry) in routes {
      if route == "recordings" {
        if entry.isEnabled == demo { entry.isEnabled = !demo }
      } else {
        let state: NSControl.StateValue = page == route ? .on : .off
        if entry.state != state { entry.state = state }
      }
    }
  }

  @objc private func openAbout() { about() }
  @objc private func openSettings() { settings() }
  @objc private func showMain() { show() }
  @objc private func openPage(_ sender: NSMenuItem) {
    guard sender.isEnabled, let page = sender.representedObject as? String,
          routes[page] === sender else { return }
    navigate(page)
  }
}
