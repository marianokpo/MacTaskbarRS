// Native window bridge for Mac Taskbar RS.
//
// Subcommands:
//   window-bridge list
//       Prints JSON with every regular running app (like the Dock) and its
//       real windows, including minimized windows and windows on other Spaces.
//   window-bridge icon <appPath> [size]
//       Renders the application icon as a PNG to stdout.
//   window-bridge serve
//       Persistent mode: reads one JSON request per line on stdin
//       ({"cmd":"list"} / {"cmd":"icon","path":"...","size":64}) and writes one
//       JSON response per line, avoiding a new process per poll.

import Cocoa
import ApplicationServices
import CoreGraphics

func axAttr(_ el: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(el, name as CFString, &value) == .success ? value : nil
}

func axString(_ el: AXUIElement, _ name: String) -> String {
    if let value = axAttr(el, name) as? String { return value }
    return ""
}

func axBool(_ el: AXUIElement, _ name: String) -> Bool {
    if let number = axAttr(el, name) as? NSNumber { return number.boolValue }
    return false
}

func axPoint(_ el: AXUIElement, _ name: String) -> CGPoint? {
    guard let value = axAttr(el, name), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero
    return AXValueGetValue(value as! AXValue, .cgPoint, &point) ? point : nil
}

func axSize(_ el: AXUIElement, _ name: String) -> CGSize? {
    guard let value = axAttr(el, name), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var size = CGSize.zero
    return AXValueGetValue(value as! AXValue, .cgSize, &size) ? size : nil
}

struct WindowOut: Codable {
    let cg_id: UInt32
    let pid: Int32
    let title: String
    let minimized: Bool
    let onscreen: Bool
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

struct AppOut: Codable {
    let key: String
    let name: String
    let bundle_id: String
    let path: String
    let pids: [Int32]
    let active: Bool
    let hidden: Bool
    let windows: [WindowOut]
}

struct ListOut: Codable {
    let screen_capture: Bool
    let trusted: Bool
    let apps: [AppOut]
}

struct CGWin {
    let id: UInt32
    let pid: Int32
    let name: String
    let x: Double
    let y: Double
    let width: Double
    let height: Double
    let onscreen: Bool
}

func collectCGWindows() -> [CGWin] {
    let options: CGWindowListOption = [.optionAll, .excludeDesktopElements]
    guard let infos = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
        return []
    }
    var result: [CGWin] = []
    for info in infos {
        let layer = (info[kCGWindowLayer as String] as? Int) ?? 0
        let alpha = (info[kCGWindowAlpha as String] as? Double) ?? 1.0
        let pid = (info[kCGWindowOwnerPID as String] as? Int32) ?? 0
        let id = (info[kCGWindowNumber as String] as? UInt32) ?? 0
        guard layer == 0, alpha > 0.05, pid > 0, id != 0 else { continue }
        let bounds = (info[kCGWindowBounds as String] as? [String: Any]) ?? [:]
        let x = (bounds["X"] as? Double) ?? 0
        let y = (bounds["Y"] as? Double) ?? 0
        let width = (bounds["Width"] as? Double) ?? 0
        let height = (bounds["Height"] as? Double) ?? 0
        let onscreen = (info[kCGWindowIsOnscreen as String] as? Bool) ?? false
        let name = (info[kCGWindowName as String] as? String) ?? ""
        result.append(CGWin(id: id, pid: pid, name: name, x: x, y: y, width: width, height: height, onscreen: onscreen))
    }
    return result
}

func listData() -> Data? {
    let running = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
    let cgWindows = collectCGWindows()
    let grouped = Dictionary(grouping: running) { app in
        let bundle = app.bundleIdentifier ?? ""
        return bundle.isEmpty ? "pid:\(app.processIdentifier)" : bundle
    }

    var apps: [AppOut] = []
    for (key, group) in grouped {
        guard let first = group.first else { continue }
        let name = first.localizedName ?? key
        let bundleId = first.bundleIdentifier ?? ""
        let path = first.bundleURL?.path ?? ""
        let pids = group.map { $0.processIdentifier }
        let active = group.contains { $0.isActive }
        let hidden = group.allSatisfy { $0.isHidden }
        var windows: [WindowOut] = []

        for app in group {
            let pid = app.processIdentifier
            let axApp = AXUIElementCreateApplication(pid)
            let axWins = (axAttr(axApp, kAXWindowsAttribute) as? [AXUIElement]) ?? []
            let pidCandidates = cgWindows.filter { $0.pid == pid }

            for win in axWins {
                guard axString(win, kAXRoleAttribute) == kAXWindowRole else { continue }
                let subrole = axString(win, kAXSubroleAttribute)
                if subrole == "AXSystemDialog" { continue }

                let minimized = axBool(win, kAXMinimizedAttribute)
                var title = axString(win, kAXTitleAttribute)
                var pos = axPoint(win, kAXPositionAttribute)
                var sz = axSize(win, kAXSizeAttribute)

                // Match the Accessibility window with its CGWindowID (needed for
                // thumbnails and to know whether it is visible in the active Space).
                var best: CGWin?
                var bestScore = Double.greatestFiniteMagnitude
                if let p = pos, let s = sz {
                    for candidate in pidCandidates {
                        if abs(candidate.x - Double(p.x)) <= 6,
                           abs(candidate.y - Double(p.y)) <= 6,
                           abs(candidate.width - Double(s.width)) <= 12,
                           abs(candidate.height - Double(s.height)) <= 12 {
                            let score = abs(candidate.x - Double(p.x)) + abs(candidate.y - Double(p.y))
                                + abs(candidate.width - Double(s.width)) + abs(candidate.height - Double(s.height))
                            if score < bestScore {
                                best = candidate
                                bestScore = score
                            }
                        }
                    }
                }
                if best == nil, !title.isEmpty {
                    best = pidCandidates.first {
                        $0.name == title && $0.width >= 120 && $0.height >= 80
                    }
                }

                // Minimized windows may not expose a usable frame through AX; use the
                // CG bounds as a fallback so the window can still be placed on a display.
                if pos == nil || sz == nil {
                    if let fallback = best, fallback.width >= 80, fallback.height >= 60 {
                        pos = CGPoint(x: fallback.x, y: fallback.y)
                        sz = CGSize(width: fallback.width, height: fallback.height)
                    }
                }
                guard let finalPos = pos, let finalSize = sz else { continue }
                if finalSize.width < 120 || finalSize.height < 80 { continue }

                if title.isEmpty, let matched = best, !matched.name.isEmpty {
                    title = matched.name
                }
                if title.isEmpty { title = name }

                windows.append(WindowOut(
                    cg_id: best?.id ?? 0,
                    pid: pid,
                    title: title,
                    minimized: minimized,
                    onscreen: best?.onscreen ?? false,
                    x: Double(finalPos.x),
                    y: Double(finalPos.y),
                    width: Double(finalSize.width),
                    height: Double(finalSize.height)
                ))
            }
        }

        apps.append(AppOut(
            key: key,
            name: name,
            bundle_id: bundleId,
            path: path,
            pids: pids,
            active: active,
            hidden: hidden,
            windows: windows
        ))
    }

    apps.sort { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    let output = ListOut(
        screen_capture: CGPreflightScreenCaptureAccess(),
        trusted: AXIsProcessTrusted(),
        apps: apps
    )
    let encoder = JSONEncoder()
    return try? encoder.encode(output)
}

func iconPNG(path: String, size: Int) -> Data? {
    let image = NSWorkspace.shared.icon(forFile: path)
    let side = max(16, min(size, 256))
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: side,
        pixelsHigh: side,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else { return nil }
    rep.size = NSSize(width: side, height: side)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    image.draw(
        in: NSRect(x: 0, y: 0, width: side, height: side),
        from: .zero,
        operation: .sourceOver,
        fraction: 1.0
    )
    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])
}

func handleBridgeRequest(_ line: String) -> Data? {
    guard let data = line.data(using: .utf8),
          let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let cmd = object["cmd"] as? String else {
        return Data("{\"ok\":false}".utf8)
    }
    if cmd == "list" {
        return listData()
    }
    if cmd == "icon" {
        let path = object["path"] as? String ?? ""
        let size = object["size"] as? Int ?? 64
        let base64 = iconPNG(path: path, size: size)?.base64EncodedString() ?? ""
        let response: [String: Any] = ["ok": !base64.isEmpty, "data": base64]
        return try? JSONSerialization.data(withJSONObject: response)
    }
    return Data("{\"ok\":false}".utf8)
}

func serveCommand() {
    while let line = readLine(strippingNewline: true) {
        if line.isEmpty { continue }
        if let response = handleBridgeRequest(line) {
            FileHandle.standardOutput.write(response)
            FileHandle.standardOutput.write(Data("\n".utf8))
        }
    }
    exit(0)
}

// ScreenCaptureKit and CGWindowList need an initialized WindowServer connection.
_ = NSApplication.shared

let arguments = Array(CommandLine.arguments.dropFirst())
let command = arguments.first ?? "list"

switch command {
case "list":
    if let data = listData() {
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data("\n".utf8))
    }
case "icon":
    let appPath = arguments.count > 1 ? arguments[1] : ""
    let iconSize = arguments.count > 2 ? (Int(arguments[2]) ?? 64) : 64
    if let png = iconPNG(path: appPath, size: iconSize) {
        FileHandle.standardOutput.write(png)
    }
case "serve":
    serveCommand()
default:
    FileHandle.standardError.write(Data("usage: window-bridge list|icon|serve\n".utf8))
    exit(2)
}
