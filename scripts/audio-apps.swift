// audio-apps — enumerate CoreAudio process objects and group them by owning app.
// Output: JSON array [{ pid, pids, name, path, bundle, playing }].
// No TCC permission is required; used by the volume mixer UI.

import AppKit
import CoreAudio
import Foundation

struct AudioApp: Codable {
    var pid: Int32
    var pids: [Int32]
    var name: String
    var path: String
    var bundle: String
    var playing: Bool
}

func property<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ initial: T) -> T? {
    var address = AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var value = initial
    var size = UInt32(MemoryLayout<T>.size)
    let status = withUnsafeMutablePointer(to: &value) { pointer in
        AudioObjectGetPropertyData(object, &address, 0, nil, &size, pointer)
    }
    return status == noErr ? value : nil
}

func stringProperty(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String {
    var address = AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var value: CFString = "" as CFString
    var size = UInt32(MemoryLayout<CFString>.size)
    let status = withUnsafeMutablePointer(to: &value) { pointer in
        AudioObjectGetPropertyData(object, &address, 0, nil, &size, pointer)
    }
    return status == noErr ? (value as String) : ""
}

func displayName(_ name: String?, path: String) -> String {
    if let name, !name.isEmpty, !name.contains("Helper") {
        return name
    }
    let base = (path as NSString).lastPathComponent
    return base.hasSuffix(".app") ? String(base.dropLast(4)) : base
}

let systemObject = AudioObjectID(kAudioObjectSystemObject)
var listAddress = AudioObjectPropertyAddress(
    mSelector: kAudioHardwarePropertyProcessObjectList,
    mScope: kAudioObjectPropertyScopeGlobal,
    mElement: kAudioObjectPropertyElementMain
)
var listSize: UInt32 = 0
guard AudioObjectGetPropertyDataSize(systemObject, &listAddress, 0, nil, &listSize) == noErr else {
    print("[]")
    exit(0)
}

let count = Int(listSize) / MemoryLayout<AudioObjectID>.size
var objects = [AudioObjectID](repeating: 0, count: count)
guard AudioObjectGetPropertyData(systemObject, &listAddress, 0, nil, &listSize, &objects) == noErr else {
    print("[]")
    exit(0)
}

let homeApplications = NSHomeDirectory() + "/Applications/"
var grouped: [String: AudioApp] = [:]

for object in objects {
    let pid: pid_t = property(object, kAudioProcessPropertyPID, 0) ?? 0
    guard pid > 0 else { continue }

    let output: UInt32 = property(object, kAudioProcessPropertyIsRunningOutput, 0) ?? 0
    let bundle = stringProperty(object, kAudioProcessPropertyBundleID)

    var target: NSRunningApplication?
    var targetBundle = bundle

    if bundle.contains(".helper") {
        let parentID = bundle.components(separatedBy: ".helper").first ?? bundle
        if let parent = NSRunningApplication.runningApplications(withBundleIdentifier: parentID).first {
            target = parent
            targetBundle = parentID
        }
    }

    if target == nil {
        target = NSRunningApplication(processIdentifier: pid)
        if let target, targetBundle.isEmpty {
            targetBundle = target.bundleIdentifier ?? bundle
        }
    }

    guard let target, var path = target.bundleURL?.path else { continue }
    if let appIndex = path.range(of: ".app") {
        path = String(path[..<appIndex.upperBound])
    }

    guard path.hasPrefix("/Applications/")
        || path.hasPrefix("/System/Applications/")
        || path.hasPrefix(homeApplications) else {
        continue
    }
    if path.contains("MacTaskbarRS") {
        continue
    }

    let name = displayName(target.localizedName, path: path)
    let playing = output != 0

    if var existing = grouped[path] {
        if !existing.pids.contains(Int32(pid)) {
            existing.pids.append(Int32(pid))
        }
        if playing && !existing.playing {
            existing.pid = Int32(pid)
            existing.playing = true
        }
        grouped[path] = existing
    } else {
        grouped[path] = AudioApp(
            pid: Int32(pid),
            pids: [Int32(pid)],
            name: name,
            path: path,
            bundle: targetBundle,
            playing: playing
        )
    }
}

let apps = grouped.values.sorted {
    if $0.playing != $1.playing { return $0.playing && !$1.playing }
    return $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending
}

if let data = try? JSONEncoder().encode(apps),
   let text = String(data: data, encoding: .utf8) {
    print(text)
} else {
    print("[]")
}
