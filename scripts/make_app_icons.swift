// Dev tool: generate pinned/tray icons into ui/icons.
import AppKit

let apps: [(String, String)] = [
    ("finder", "/System/Library/CoreServices/Finder.app"),
    ("brave", "/Applications/Brave Browser.app"),
    ("apps", "/System/Applications/Apps.app"),
    ("messages", "/System/Applications/Messages.app"),
    ("mail", "/System/Applications/Mail.app"),
    ("appstore", "/System/Applications/App Store.app"),
    ("settings", "/System/Applications/System Settings.app"),
    ("nimble", "/Applications/Nimble Commander.app"),
    ("vlc", "/Applications/VLC.app"),
    ("shottr", "/Applications/Shottr.app"),
    ("ice", "/Applications/Ice.app"),
    ("rectangle", "/Applications/Rectangle.app"),
    ("alttab", "/Applications/AltTab.app"),
    ("dockdoor", "/Applications/DockDoor.app"),
    ("opencode", "/Applications/OpenCode.app"),
    ("hex", "/Applications/Hex.app"),
    ("notes", "/System/Applications/Notes.app"),
    ("music", "/System/Applications/Music.app"),
    ("preview", "/System/Applications/Preview.app"),
    ("terminal", "/System/Applications/Utilities/Terminal.app"),
]

let outDir = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icons"
try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)

for (slug, path) in apps {
    guard FileManager.default.fileExists(atPath: path) else {
        print("omitido: \(slug) (\(path))")
        continue
    }
    let icon = NSWorkspace.shared.icon(forFile: path)
    let target = NSImage(size: NSSize(width: 128, height: 128))
    target.lockFocus()
    icon.draw(in: NSRect(x: 0, y: 0, width: 128, height: 128))
    target.unlockFocus()
    guard let tiff = target.tiffRepresentation,
          let rep = NSBitmapImageRep(data: tiff),
          let png = rep.representation(using: .png, properties: [:]) else {
        print("error: \(slug)")
        continue
    }
    let dest = "\(outDir)/\(slug).png"
    try png.write(to: URL(fileURLWithPath: dest))
    print("ok: \(dest)")
}
