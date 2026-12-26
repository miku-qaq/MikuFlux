import AppKit

let dir = URL(fileURLWithPath: CommandLine.arguments[1])
for s in [16, 32, 128, 256, 512] {
  for factor in [1, 2] {
    let n = s * factor
    let rep = NSBitmapImageRep(
      bitmapDataPlanes: nil, pixelsWide: n, pixelsHigh: n, bitsPerSample: 8, samplesPerPixel: 4,
      hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current!.cgContext.scaleBy(x: CGFloat(n) / 1024, y: CGFloat(n) / 1024)
    let box = NSBezierPath(
      roundedRect: CGRect(x: 92, y: 92, width: 840, height: 840), xRadius: 192, yRadius: 192)
    NSGradient(
      starting: NSColor(red: 0.10, green: 0.19, blue: 0.21, alpha: 1),
      ending: NSColor(red: 0.025, green: 0.049, blue: 0.08, alpha: 1))!.draw(in: box, angle: -90)
    NSColor(white: 1, alpha: 0.16).setStroke()
    box.lineWidth = 5
    box.stroke()
    let m = NSBezierPath()
    for points in [
      [(3, 27), (3, 12), (9, 8), (20, 19), (31, 8), (37, 12), (37, 27)],
      [(10, 31), (10, 19), (20, 29), (30, 19), (30, 31)],
    ] {
      for (k, p) in points.enumerated() {
        let point = CGPoint(x: 512 + (p.0 - 20) * 17, y: 512 - (p.1 - 20) * 17)
        if k == 0 { m.move(to: point) } else { m.line(to: point) }
      }
    }
    m.lineWidth = 68
    m.lineJoinStyle = .round
    m.lineCapStyle = .round
    NSColor(red: 0.29, green: 0.87, blue: 0.81, alpha: 1).setStroke()
    m.stroke()
    let path = "icon_\(s)x\(s)" + (factor == 2 ? "@2x" : "") + ".png"
    try rep.representation(using: .png, properties: [:])!.write(
      to: dir.appendingPathComponent(path))
  }
}
let menu = NSBitmapImageRep(
  bitmapDataPlanes: nil, pixelsWide: 40, pixelsHigh: 40, bitsPerSample: 8, samplesPerPixel: 4,
  hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: menu)
let logo = NSBezierPath()
for points in [
  [(3, 27), (3, 12), (9, 8), (20, 19), (31, 8), (37, 12), (37, 27)],
  [(10, 31), (10, 19), (20, 29), (30, 19), (30, 31)],
] {
  for (k, p) in points.enumerated() {
    let point = CGPoint(x: p.0, y: 40 - p.1)
    if k == 0 { logo.move(to: point) } else { logo.line(to: point) }
  }
}
logo.lineWidth = 4
logo.lineCapStyle = .round
logo.lineJoinStyle = .round
NSColor.black.setStroke()
logo.stroke()
try menu.representation(using: .png, properties: [:])!.write(
  to: dir.deletingLastPathComponent().appendingPathComponent("Menu.png"))
