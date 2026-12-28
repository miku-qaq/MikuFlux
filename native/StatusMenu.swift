import AppKit
import SwiftUI

/// A bounded summary of the live fleet. No sample history, arguments or remote commands.
struct MenuSnapshot: Decodable, Equatable {
  struct Host: Decodable, Equatable, Identifiable {
    enum State: String, Decodable { case online, connecting, offline, error, stale }
    let name: String
    let status: State
    let devices: Int
    let idle: Int?
    let util: Int?
    let model: String
    let job: String?
    var id: String { name }
    var online: Bool { status == .online }
  }
  let detail: String
  let demo: Bool
  let page: String
  let selected: String
  let online: Int
  let devices: Int
  let idle: Int?
  let util: Int?
  let alerts: Int
  let hosts: [Host]

  static let empty = MenuSnapshot(
    detail: "MikuFlux", demo: false, page: "overview", selected: "", online: 0, devices: 0,
    idle: nil, util: nil, alerts: 0, hosts: [])

  static func read(_ message: [String: Any]) -> Self? {
    guard let entries = message["hosts"] as? [[String: Any]], entries.count <= 64,
      JSONSerialization.isValidJSONObject(message),
      let bytes = try? JSONSerialization.data(withJSONObject: message),
      let data = try? JSONDecoder().decode(Self.self, from: bytes),
      data.online >= 0, data.alerts >= 0,
      valid(data.devices, data.idle, data.util),
      Set(data.hosts.map(\.name)).count == entries.count,
      data.hosts.allSatisfy({
        !$0.name.isEmpty && $0.name.utf8.count <= 255 && valid($0.devices, $0.idle, $0.util)
      })
    else { return nil }
    return data
  }

  private static func valid(_ count: Int, _ idle: Int?, _ util: Int?) -> Bool {
    count >= 0 && (0...count).contains(idle ?? 0) && (0...100).contains(util ?? 0)
  }

  func stateLabel(_ en: Bool) -> String {
    if demo { return en ? "Demo" : "演示" }
    if online > 0 { return en ? "Live" : "实时" }
    if hosts.contains(where: { $0.status == .connecting }) { return en ? "Connecting" : "连接中" }
    if hosts.contains(where: { $0.status == .error }) { return en ? "Connection error" : "连接异常" }
    if hosts.contains(where: { $0.status == .stale }) { return en ? "Stale" : "采样超时" }
    return en ? "Offline" : "未连接"
  }

  func title(_ mode: MenuDisplay, english en: Bool, reserve: Bool = false) -> String {
    if mode == .icon { return "" }
    if demo || online == 0 { return stateLabel(en) }
    let count = reserve ? String(devices) : idle.map(String.init) ?? "—"
    let free = en ? "\(count) idle" : "\(count) 卡空闲"
    let load = reserve ? "GPU 100%" : "GPU " + (util.map { "\($0)%" } ?? "—")
    switch mode {
    case .overview:
      let servers = en ? "\(online) \(online == 1 ? "host" : "hosts")" : "\(online) 台"
      return [servers, free, load].joined(separator: " · ")
    case .utilization: return load
    case .idle: return free
    case .icon: return ""
    }
  }
}

enum MenuDisplay: String, CaseIterable {
  case overview, utilization, idle, icon
  static let key = "MikuFluxMenuDisplay"
  func label(_ en: Bool) -> String {
    switch self {
    case .overview: return en ? "Fleet summary" : "集群概览"
    case .utilization: return en ? "Average GPU utilization" : "平均 GPU 利用率"
    case .idle: return en ? "Idle device count" : "空闲卡数"
    case .icon: return en ? "Icon only" : "仅图标"
    }
  }
}

enum MenuAction: Equatable {
  case show, settings, quit, display, page(String), host(String)
}

@MainActor
final class StatusMenu: NSObject {
  private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  private let popover = NSPopover()
  private let performAction: (MenuAction) -> Void
  private let logo: NSImage?
  private var display = MenuDisplay(rawValue: UserDefaults.standard.string(forKey: MenuDisplay.key) ?? "") ?? .overview
  private var snapshot = MenuSnapshot.empty
  private var english = false
  private var panel: NSHostingController<StatusPanel>?

  init(action: @escaping (MenuAction) -> Void) {
    self.performAction = action
    logo = Bundle.main.url(forResource: "Menu", withExtension: "png").flatMap(NSImage.init(contentsOf:))
    super.init()
    logo?.size = NSSize(width: 18, height: 18)
    logo?.isTemplate = true
    if let button = item.button {
      button.image = logo ?? NSImage(systemSymbolName: "cpu", accessibilityDescription: nil)
      button.font = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .medium)
      button.target = self
      button.action = #selector(toggle(_:))
      button.sendAction(on: [.leftMouseUp, .rightMouseUp])
    }
    popover.behavior = .transient
    popover.animates = false
    updateButton()
  }

  func update(_ data: MenuSnapshot, english en: Bool) {
    guard data != snapshot || en != english else { return }
    snapshot = data
    english = en
    updateButton()
    if popover.isShown { updatePanel() }
  }

  func applyAppearance(_ appearance: NSAppearance?) { popover.appearance = appearance }
  func close() { popover.performClose(nil) }

  private func updateButton() {
    guard let button = item.button else { return }
    let size = Self.configure(button, for: snapshot, display: display, english: english)
    if item.length != size { item.length = size }
  }

  /// Measure a detached copy to reserve space for 100% and the maximum idle
  /// count. Never put the sizing placeholder into the live menu or VoiceOver.
  static func configure(
    _ button: NSStatusBarButton, for snapshot: MenuSnapshot, display: MenuDisplay, english: Bool
  ) -> CGFloat {
    let text = snapshot.title(display, english: english)
    button.imagePosition = text.isEmpty ? .imageOnly : .imageLeading
    button.title = text.isEmpty ? "" : " " + text
    button.toolTip = snapshot.detail
    button.setAccessibilityLabel("MikuFlux")
    button.setAccessibilityValue(snapshot.detail)
    guard !snapshot.demo, snapshot.online > 0, display != .icon,
      let cell = button.cell?.copy() as? NSButtonCell else { return NSStatusItem.variableLength }
    cell.title = " " + snapshot.title(display, english: english, reserve: true)
    return ceil(max(cell.cellSize.width, button.intrinsicContentSize.width))
  }

  private func updatePanel() {
    let root = StatusPanel(data: snapshot, en: english, logo: logo) { [weak self] action in
      guard let self else { return }
      if action == .display { self.displayOptions(); return }
      if case .host(let name) = action,
        !self.snapshot.hosts.contains(where: { $0.online && $0.name == name }) { return }
      self.close()
      self.performAction(action)
    }
    if let panel { panel.rootView = root }
    else {
      let controller = NSHostingController(rootView: root)
      controller.sizingOptions = []
      panel = controller
      popover.contentViewController = controller
    }
    if let panel {
      let size = panel.sizeThatFits(in: NSSize(width: StatusPanel.width, height: 1000))
      if size != popover.contentSize { popover.contentSize = size }
    }
  }

  @objc private func toggle(_ sender: NSStatusBarButton) {
    if NSApp.currentEvent?.type == .rightMouseUp || NSApp.currentEvent?.modifierFlags.contains(.control) == true {
      close()
      displayOptions()
    } else if popover.isShown {
      close()
    } else {
      updatePanel()
      popover.show(relativeTo: sender.bounds, of: sender, preferredEdge: .minY)
      popover.contentViewController?.view.window?.makeKey()
    }
  }

  private func displayOptions() {
    let menu = NSMenu()
    menu.addItem(.sectionHeader(title: english ? "Menu bar display" : "菜单栏显示"))
    for option in MenuDisplay.allCases {
      let choice = menu.addItem(withTitle: option.label(english), action: #selector(choose(_:)), keyEquivalent: "")
      choice.target = self
      choice.representedObject = option.rawValue
      choice.state = option == display ? .on : .off
    }
    menu.popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)
  }

  @objc private func choose(_ sender: NSMenuItem) {
    guard let value = sender.representedObject as? String, let mode = MenuDisplay(rawValue: value) else { return }
    display = mode
    UserDefaults.standard.set(value, forKey: MenuDisplay.key)
    updateButton()
  }
}
