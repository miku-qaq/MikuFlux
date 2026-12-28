// Exercise native menu targets and validation offline without opening a window.
import AppKit

@main
struct MenuTests {
  @MainActor
  static func main() {
    let app = NSApplication.shared
    for english in [false, true] {
      var actions: [String] = []
      let menus = ApplicationMenus(
        english: english, about: { actions.append("about") }, settings: { actions.append("settings") },
        show: { actions.append("show") }, navigate: { actions.append($0) })
      menus.install()
      let bar = app.mainMenu!
      let titles = english ? ["MikuFlux", "Edit", "View", "Window"] : ["MikuFlux", "编辑", "显示", "窗口"]
      precondition(Array(bar.items.prefix(4)).map(\.title) == titles)
      func item(_ menu: Int, _ key: String, _ flags: NSEvent.ModifierFlags = .command) -> NSMenuItem {
        let matches = bar.items[menu].submenu!.items.filter {
          $0.keyEquivalent == key && $0.keyEquivalentModifierMask == flags
        }
        precondition(matches.count == 1, "Missing or duplicate shortcut for \(key)")
        return matches[0]
      }
      func click(_ entry: NSMenuItem) {
        precondition(entry.target === menus && entry.isEnabled)
        precondition(app.sendAction(entry.action!, to: entry.target, from: entry))
      }
      click(bar.items[0].submenu!.items.first!)
      click(item(0, ","))
      click(item(3, "0"))
      precondition(actions == ["about", "settings", "show"])

      // WebKit needs to receive editing actions via the first responder.
      precondition(item(1, "c").title == (english ? "Copy" : "拷贝"))
      for (key, selector) in [("z", "undo:"), ("x", "cut:"), ("c", "copy:"),
                              ("v", "paste:"), ("a", "selectAll:")] {
        precondition(item(1, key).action == NSSelectorFromString(selector))
        precondition(item(1, key).target == nil)
      }
      precondition(item(1, "z", [.shift, .command]).action == NSSelectorFromString("redo:"))
      precondition(item(0, "q").action == #selector(NSApplication.terminate(_:)))
      precondition(item(3, "w").action == #selector(NSWindow.performClose(_:)))
      precondition(item(3, "m").action == #selector(NSWindow.performMiniaturize(_:)))
      precondition(item(3, "f", [.control, .command]).action == #selector(NSWindow.toggleFullScreen(_:)))

      let pages = ["overview", "twin", "gpu", "process", "timeline", "trace", "alerts"]
      let view = bar.items[2].submenu!
      precondition(item(2, "2").title == (english ? "Digital Twin" : "数字孪生"))
      actions.removeAll()
      for (index, page) in pages.enumerated() {
        let entry = item(2, String(index + 1))
        precondition(entry.image != nil, "Missing icon for \(page)")
        click(entry)
        menus.update(page: page, demo: false)
        view.update()
        precondition(view.items.filter { $0.state == .on } == [entry])
      }
      precondition(actions == pages)
      let recordings = item(2, "o")
      menus.update(page: "twin", demo: true)
      view.update()
      precondition(!recordings.isEnabled && item(2, "2").state == .on)
      menus.update(page: "twin", demo: false)
      view.update()
      click(recordings)
      precondition(actions.last == "recordings")
    }
    precondition(!app.windows.contains(where: \.isVisible))
    print("✓ Chinese and English application menus, responder actions, page shortcuts and demo gating")
  }
}
