// Dev tool: generate real app icons for every installed app into ui/icons/apps.
import AppKit

let roots = [
    "/Applications",
    "/Applications/Utilities",
    "/System/Applications",
    "/System/Applications/Utilities",
]
var paths: [String] = []
for root in roots {
    if let items = try? FileManager.default.contentsOfDirectory(atPath: root) {
        for item in items where item.hasSuffix(".app") {
            paths.append("\(root)/\(item)")
        }
    }
}
paths.append("/System/Library/CoreServices/Finder.app")

// Deduplicar manteniendo orden
var seen = Set<String>()
paths = paths.filter { seen.insert($0).inserted }

let outRoot = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "ui"
let iconsDir = "\(outRoot)/icons/apps"
try? FileManager.default.createDirectory(atPath: iconsDir, withIntermediateDirectories: true)

var map: [String: String] = [:]
for (index, path) in paths.enumerated() {
    guard FileManager.default.fileExists(atPath: path) else { continue }
    let icon = NSWorkspace.shared.icon(forFile: path)
    let target = NSImage(size: NSSize(width: 64, height: 64))
    target.lockFocus()
    icon.draw(in: NSRect(x: 0, y: 0, width: 64, height: 64))
    target.unlockFocus()
    guard let tiff = target.tiffRepresentation,
          let rep = NSBitmapImageRep(data: tiff),
          let png = rep.representation(using: .png, properties: [:]) else {
        continue
    }
    let file = "app_\(index).png"
    let dest = "\(iconsDir)/\(file)"
    try png.write(to: URL(fileURLWithPath: dest))
    map[path] = "icons/apps/\(file)"
}

let data = try JSONSerialization.data(withJSONObject: map, options: [.prettyPrinted, .sortedKeys])
try data.write(to: URL(fileURLWithPath: "\(outRoot)/app-icons.json"))
print("iconos: \(map.count), json: \(outRoot)/app-icons.json")
