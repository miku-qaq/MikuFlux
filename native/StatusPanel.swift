import SwiftUI

/// Rendered only on demand. The main window and this panel share one live source.
struct StatusPanel: View {
  static let width: CGFloat = 348
  let data: MenuSnapshot
  let en: Bool
  let logo: NSImage?
  let action: (MenuAction) -> Void
  @Environment(\.colorScheme) private var scheme

  private var teal: Color {
    scheme == .dark ? Color(red: 0.32, green: 0.87, blue: 0.78) : Color(red: 0.0, green: 0.46, blue: 0.41)
  }
  private var statusColor: Color {
    if data.demo { return .purple }
    if data.online > 0 { return teal }
    return data.hosts.contains(where: { $0.status == .error || $0.status == .stale }) ? .orange : .secondary
  }

  var body: some View {
    VStack(spacing: 0) {
      header.padding(.horizontal, 16).padding(.vertical, 12)
      if data.online > 0 {
        HStack(spacing: 0) {
          metric(String(data.online), en ? "Hosts online" : "在线主机")
          Divider().frame(height: 30)
          metric(data.idle.map(String.init) ?? "—", en ? "Idle / total" : "空闲卡 / 总卡", total: data.devices)
          Divider().frame(height: 30)
          metric(percent(data.util), en ? "Avg. GPU" : "平均利用率")
        }
        .padding(.vertical, 12)
        .background(teal.opacity(0.075), in: RoundedRectangle(cornerRadius: 12))
        .padding(.horizontal, 14)
      }
      HStack {
        Text(en ? "Servers" : "服务器").fontWeight(.semibold)
        Spacer()
        Button { action(.page("overview")) } label: {
          HStack(spacing: 4) {
            Text(en ? "Overview" : "查看总览")
            Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold))
          }.foregroundStyle(teal).padding(4)
        }
      }
      .font(.system(size: 12)).padding(.horizontal, 18).padding(.top, 10).padding(.bottom, 5)
      if data.hosts.isEmpty {
        VStack(spacing: 8) {
          Image(systemName: "server.rack").font(.system(size: 26, weight: .light))
          Text(en ? "Connect a server in Overview to see live usage." : "在总览中连接服务器，即可查看实时负载。")
            .font(.system(size: 12))
        }.foregroundStyle(.secondary).frame(height: 90)
      } else if listHeight > 260 {
        ScrollView { serverList }.frame(height: 260)
      } else {
        serverList
      }
      HStack(spacing: 6) {
        shortcut("cube", en ? "Digital Twin" : "数字孪生", "twin")
        shortcut("clock.arrow.circlepath", en ? "Recordings" : "本地记录", "recordings")
          .disabled(data.demo).opacity(data.demo ? 0.45 : 1)
        shortcut("bell", en ? "Alerts" : "告警", "alerts")
      }.padding(.horizontal, 14).padding(.vertical, 12)
      Divider()
      HStack {
        Button { action(.show) } label: {
          Label(en ? "Show MikuFlux" : "显示主窗口", systemImage: "macwindow")
            .labelStyle(.titleAndIcon).padding(5)
        }
        Spacer()
        Button { action(.quit) } label: {
          Label(en ? "Quit" : "退出", systemImage: "power")
            .labelStyle(.titleAndIcon).foregroundStyle(.secondary).padding(5)
        }
      }.font(.system(size: 12)).padding(.horizontal, 14).padding(.vertical, 8)
    }
    .buttonStyle(PanelButton()).frame(width: Self.width).fixedSize(horizontal: false, vertical: true)
  }

  private var header: some View {
    HStack(spacing: 7) {
      if let logo {
        Image(nsImage: logo).renderingMode(.template).resizable().scaledToFit()
          .frame(width: 21, height: 21).foregroundStyle(teal).accessibilityHidden(true)
      }
      Text("MikuFlux").font(.system(size: 16, weight: .bold))
      HStack(spacing: 4) {
        Circle().fill(statusColor).frame(width: 5, height: 5)
        Text(data.stateLabel(en)).font(.system(size: 11, weight: .medium))
      }
      .padding(.horizontal, 7).padding(.vertical, 3).foregroundStyle(statusColor)
      .background(statusColor.opacity(0.11), in: Capsule())
      Spacer()
      icon("slider.horizontal.3", en ? "Menu bar display" : "菜单栏显示", .display)
      icon("gearshape", en ? "Settings" : "设置", .settings)
    }
  }

  private func icon(_ symbol: String, _ title: String, _ target: MenuAction) -> some View {
    Button { action(target) } label: {
      Image(systemName: symbol).font(.system(size: 14)).frame(width: 25, height: 25)
    }.accessibilityLabel(title).help(title)
  }

  private func metric(_ value: String, _ label: String, total: Int? = nil) -> some View {
    VStack(spacing: 4) {
      HStack(alignment: .firstTextBaseline, spacing: 3) {
        Text(value).font(.system(size: 21, weight: .semibold, design: .rounded)).foregroundStyle(teal)
        if let total {
          Text("/ \(total)").font(.system(size: 13, weight: .medium)).foregroundStyle(.secondary)
        }
      }.monospacedDigit().lineLimit(1).minimumScaleFactor(0.72)
      Text(label).font(.system(size: 11)).foregroundStyle(.secondary)
    }.frame(maxWidth: .infinity).accessibilityElement(children: .combine)
  }

  private func percent(_ value: Int?) -> String { value.map { "\($0)%" } ?? "—" }
  private func rowHeight(_ host: MenuSnapshot.Host) -> CGFloat { host.job == nil ? 53 : 74 }
  private var listHeight: CGFloat {
    data.hosts.reduce(0) { $0 + rowHeight($1) + 2 } - 2
  }
  private var serverList: some View {
    VStack(spacing: 2) {
      ForEach(data.hosts) { host in
        if host.online {
          Button { action(.host(host.name)) } label: { row(host) }
            .help(([host.name, host.model, host.job ?? ""] + [en ? "Open live twin" : "打开实时数字孪生"])
              .filter { !$0.isEmpty }.joined(separator: " · "))
        } else { row(host) }
      }
    }.padding(.horizontal, 12)
  }

  private func row(_ host: MenuSnapshot.Host) -> some View {
    let current = host.name == data.selected
    let count = host.idle.map(String.init) ?? "—"
    let idle = en ? "\(count)/\(host.devices) idle" : "空闲 \(count) / \(host.devices)"
    return VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 9) {
        Image(systemName: "server.rack").font(.system(size: 16))
          .foregroundStyle(current && host.online ? teal : .secondary)
        VStack(alignment: .leading, spacing: 4) {
          HStack(spacing: 5) {
            Text(verbatim: host.name).font(.system(size: 13, weight: .semibold)).truncationMode(.middle)
            if current {
              Text(en ? "Selected" : "当前").font(.system(size: 10, weight: .medium))
                .foregroundStyle(teal).fixedSize()
            }
          }
          if host.online {
            HStack(spacing: 5) {
              if !host.model.isEmpty { Text(verbatim: host.model); Text("·") }
              Text(idle).fixedSize().monospacedDigit()
            }.foregroundStyle(.secondary)
          } else {
            switch host.status {
            case .error: Text(en ? "Connection error" : "连接异常").foregroundStyle(.red)
            case .connecting: Text(en ? "Connecting…" : "连接中…").foregroundStyle(.secondary)
            case .stale: Text(en ? "Sample expired" : "采样超时").foregroundStyle(.orange)
            default: Text(en ? "Offline" : "未连接").foregroundStyle(.secondary)
            }
          }
        }.font(.system(size: 11)).frame(maxWidth: .infinity, alignment: .leading)
        if host.online {
          VStack(alignment: .trailing, spacing: 7) {
            Text(percent(host.util)).font(.system(size: 13, weight: .medium)).monospacedDigit()
            Capsule().fill(Color.primary.opacity(0.10)).frame(width: 54, height: 4)
              .overlay(alignment: .leading) {
                Capsule().fill(teal).frame(width: 54 * CGFloat(host.util ?? 0) / 100)
              }
          }
          Image(systemName: "chevron.right").foregroundStyle(.tertiary)
            .font(.system(size: 10, weight: .semibold))
        }
      }
      if host.online, let job = host.job {
        HStack(spacing: 4) {
          Image(systemName: "waveform.path.ecg")
          Text(verbatim: job).monospacedDigit().minimumScaleFactor(0.9)
        }.font(.system(size: 11)).foregroundStyle(teal).padding(.leading, 31)
      }
    }
    .lineLimit(1).padding(.horizontal, 10).frame(height: rowHeight(host))
    .background(current ? teal.opacity(0.09) : .clear, in: RoundedRectangle(cornerRadius: 9))
    .accessibilityElement(children: .combine)
  }

  private func shortcut(_ symbol: String, _ label: String, _ page: String) -> some View {
    Button { action(.page(page)) } label: {
      HStack(spacing: 4) {
        Image(systemName: symbol).foregroundStyle(teal)
        Text(label)
        if page == "alerts" && data.alerts > 0 {
          Text(String(data.alerts)).monospacedDigit().foregroundStyle(.orange)
        }
      }
      .font(.system(size: 12, weight: .medium)).lineLimit(1).minimumScaleFactor(0.85)
      .frame(maxWidth: .infinity).frame(height: 32)
      .background(Color.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 8))
    }
  }
}

private struct PanelButton: ButtonStyle {
  @State private var hovered = false
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.contentShape(Rectangle())
      .background(Color.primary.opacity(configuration.isPressed ? 0.12 : hovered ? 0.065 : 0),
                  in: RoundedRectangle(cornerRadius: 8))
      .onHover { hovered = $0 }
  }
}
