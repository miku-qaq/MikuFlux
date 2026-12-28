import SwiftUI

// Render the real view without launching the app, creating a status item, or opening any window.
@main
struct StatusPanelTest {
  typealias Row = [String: Any]
  @MainActor
  static func main() throws {
    let app = NSApplication.shared
    let rows: [Row] = [
      ["name": "compute-01", "model": "A100 80GB", "status": "online", "devices": 4,
       "idle": 0, "util": 94, "job": "GPT · 第 128 步 · Loss 0.142"],
      ["name": "compute-02", "model": "RTX A6000", "status": "online", "devices": 4,
       "idle": 2, "util": 38],
      ["name": "compute-03", "model": "V100-SXM2-32GB", "status": "online", "devices": 8,
       "idle": 6, "util": 12],
      ["name": "compute-04", "model": "H100 80GB HBM3", "status": "online", "devices": 8,
       "idle": 8, "util": 0],
    ]
    let sample: Row = [
      "type": "menu", "detail": "Test", "demo": false, "page": "twin", "selected": "compute-01",
      "online": 4, "devices": 24, "idle": 16, "util": 26, "alerts": 2, "hosts": rows,
    ]
    func read(_ values: Row = [:]) -> MenuSnapshot? {
      MenuSnapshot.read(sample.merging(values) { _, value in value })
    }
    let current = read()!
    precondition(current.hosts.first?.job == "GPT · 第 128 步 · Loss 0.142")
    precondition(current.title(.overview, english: false) == "4 台 · 16 卡空闲 · GPU 26%")
    precondition(current.title(.overview, english: true) == "4 hosts · 16 idle · GPU 26%")
    precondition(current.title(.idle, english: true) == "16 idle")
    precondition(current.title(.icon, english: false).isEmpty)
    precondition(current.title(.utilization, english: false) == "GPU 26%")
    precondition(MenuSnapshot.empty.title(.overview, english: false) == "未连接")
    let demo = read(["demo": true, "alerts": 0])!
    precondition(demo.title(.idle, english: true) == "Demo")
    let missing = read(["util": NSNull(), "idle": NSNull()])!
    precondition(missing.title(.overview, english: false) == "4 台 · — 卡空闲 · GPU —")
    precondition(read(["hosts": rows + rows]) == nil)
    precondition(read(["hosts": Array(repeating: rows[0], count: 65)]) == nil)
    precondition(read(["idle": 25]) == nil && read(["devices": -1]) == nil)
    precondition(read(["util": 101]) == nil && read(["alerts": -1]) == nil)
    precondition(read(["hosts": [["status": "online"]]]) == nil)
    var long = rows
    long[0]["name"] = "long-compute-server-regional-cluster-0123456789"
    long[0]["model"] = "H100 80GB HBM3 / RTX A6000 / V100-SXM2-32GB"
    long[0]["job"] = "Llama · Step 12756389 · Loss 0.00251"
    long[1]["status"] = "error"
    long[2]["status"] = "stale"
    long[3]["util"] = NSNull()
    long[3]["idle"] = NSNull()
    let english = read(["hosts": long, "online": 2, "devices": 12, "idle": NSNull(),
                        "alerts": 300, "selected": long[0]["name"]!, "util": 94])!
    let many = read(["hosts": rows + long.prefix(1), "online": 5, "devices": 28, "util": 36])!
    let logo = NSImage(contentsOfFile: "build/Menu.png")
    logo?.isTemplate = true
    let button = NSStatusBarButton(frame: .zero)
    button.image = logo ?? NSImage(size: NSSize(width: 18, height: 18))
    button.image?.size = NSSize(width: 18, height: 18)
    button.font = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .medium)
    for mode in MenuDisplay.allCases {
      var lengths = Set<CGFloat>()
      for value in [0, 9, 10, 99, 100] {
        let next = read(["idle": min(value, 24), "util": value])!
        let width = StatusMenu.configure(button, for: next, display: mode, english: false)
        precondition(button.title.trimmingCharacters(in: .whitespaces) == next.title(mode, english: false))
        precondition(mode == .icon ? width == NSStatusItem.variableLength : width >= button.intrinsicContentSize.width)
        lengths.insert(width)
      }
      precondition(lengths.count == 1, "Jitter in \(mode) \(lengths)")
    }
    let snapshots: [(String, MenuSnapshot, Bool, ColorScheme)] = [
      ("live", current, false, .light), ("dark", current, false, .dark),
      ("english", english, true, .light), ("empty", .empty, false, .light),
      ("scroll", many, false, .dark),
    ]
    for (name, data, en, scheme) in snapshots {
      let panel = StatusPanel(data: data, en: en, logo: logo, action: { _ in })
      let host = NSHostingController(rootView: panel)
      host.sizingOptions = []
      let size = host.sizeThatFits(in: CGSize(width: StatusPanel.width, height: 1000))
      precondition(size.width == StatusPanel.width && (200...550).contains(size.height), "\(name) \(size)")
      let view = panel.background(scheme == .dark ? Color(white: 0.125) : Color(white: 0.985))
        .environment(\.colorScheme, scheme)
      let dir = CommandLine.arguments.dropFirst().first
      var rep: NSBitmapImageRep?
      if name == "scroll" {
        // ImageRenderer omits AppKit scroll views. Exercise the actual clip
        // area and the last row in an offscreen host, never ordered front.
        let frame = NSRect(origin: .zero, size: size)
        let hidden = NSWindow(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: true)
        let root = NSHostingView(rootView: view)
        hidden.contentView = root
        root.frame = frame
        root.layoutSubtreeIfNeeded()
        func scrollingView(_ child: NSView) -> NSScrollView? {
          if let scroll = child as? NSScrollView { return scroll }
          for subview in child.subviews {
            if let scroll = scrollingView(subview) { return scroll }
          }
          return nil
        }
        let scroll = scrollingView(root)!
        let doc = scroll.documentView!
        precondition(doc.bounds.height >= 310 && scroll.documentVisibleRect.height <= 261)
        if dir != nil, let bitmap = root.bitmapImageRepForCachingDisplay(in: frame) {
          root.cacheDisplay(in: frame, to: bitmap)
          rep = bitmap
        }
        doc.scrollToVisible(NSRect(x: 0, y: doc.bounds.maxY - 1, width: 1, height: 1))
        precondition(scroll.documentVisibleRect.maxY >= doc.bounds.maxY - 1)
        precondition(!hidden.isVisible)
      } else if dir != nil {
        let renderer = ImageRenderer(content: view)
        renderer.scale = 2
        rep = NSBitmapImageRep(cgImage: renderer.cgImage!)
      }
      if let dir, let rep {
        let target = URL(fileURLWithPath: dir).appendingPathComponent("\(name).png")
        try rep.representation(using: .png, properties: [:])!.write(to: target)
      }
    }
    precondition(!app.windows.contains(where: \.isVisible))
    print("✓ Native status text, missing values, input bounds, compact panel and scrolling layouts")
  }
}
