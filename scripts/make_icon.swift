// Dev tool: render the legacy app icon into dist/icon.iconset.
import AppKit

let size = NSSize(width: 512, height: 512)
let image = NSImage(size: size)
image.lockFocus()

// Fondo redondeado oscuro
let bg = NSBezierPath(roundedRect: NSRect(x: 0, y: 0, width: 512, height: 512), xRadius: 96, yRadius: 96)
NSColor(calibratedRed: 0.07, green: 0.07, blue: 0.09, alpha: 1.0).setFill()
bg.fill()

// Cuatro cuadrados azules (logo Windows)
let blue = NSColor(calibratedRed: 0.30, green: 0.76, blue: 1.0, alpha: 1.0)
blue.setFill()
let s: CGFloat = 92
let gap: CGFloat = 18
let startX: CGFloat = (512 - (s * 2 + gap)) / 2
let startY: CGFloat = (512 - (s * 2 + gap)) / 2 + 16
for row in 0..<2 {
    for col in 0..<2 {
        let rect = NSRect(x: startX + CGFloat(col) * (s + gap), y: startY + CGFloat(row) * (s + gap), width: s, height: s)
        NSBezierPath(roundedRect: rect, xRadius: 10, yRadius: 10).fill()
    }
}

// Taskbar strip
let bar = NSBezierPath(roundedRect: NSRect(x: 92, y: 74, width: 328, height: 34), xRadius: 17, yRadius: 17)
NSColor(calibratedWhite: 1.0, alpha: 0.16).setFill()
bar.fill()

image.unlockFocus()

guard let tiff = image.tiffRepresentation,
      let rep = NSBitmapImageRep(data: tiff),
      let png = rep.representation(using: .png, properties: [:]) else {
    fputs("No se pudo generar el PNG\n", stderr)
    exit(1)
}
let path = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon.png"
try png.write(to: URL(fileURLWithPath: path))
print("icono escrito en \(path)")
