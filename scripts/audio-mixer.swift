// audio-mixer — per-app Core Audio Process Taps engine for macOS 14.2+.
//
// JSON-lines protocol over stdin/stdout:
//   {"cmd":"permission"}                         -> {"ok":true,"permission":"granted|denied|unknown"}
//   {"cmd":"set","key":"...","pids":[...],"gain":0.0-1.5} -> {"ok":true,"taps":N,"active":bool}
//   {"cmd":"master","boost":1.0-1.5}             -> {"ok":true,"boost":...,"taps":N}
//   {"cmd":"status"} / {"cmd":"stop"}
//
// For each app whose gain differs from 100% (or while master boost > 1) the
// helper creates a private tap with `.mutedWhenTapped`, a private aggregate
// device around the current default output and an IOProc that replays the tap
// audio with ramped gain and a soft limiter. TCC audio-capture permission is
// preflighted/requested before any muting tap is created.

import CoreAudio
import Darwin
import Foundation

// MARK: - Helpers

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

func stringProperty(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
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
    return status == noErr ? (value as String) : nil
}

let systemObject = AudioObjectID(kAudioObjectSystemObject)

func defaultOutputUID() -> String? {
    guard let device: AudioDeviceID = property(systemObject, kAudioHardwarePropertyDefaultOutputDevice, 0) else {
        return nil
    }
    return stringProperty(device, kAudioDevicePropertyDeviceUID)
}

func processObject(for pid: pid_t) -> AudioObjectID? {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyProcessObjectList,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(systemObject, &address, 0, nil, &size) == noErr else {
        return nil
    }
    let count = Int(size) / MemoryLayout<AudioObjectID>.size
    var objects = [AudioObjectID](repeating: 0, count: count)
    guard AudioObjectGetPropertyData(systemObject, &address, 0, nil, &size, &objects) == noErr else {
        return nil
    }
    return objects.first { (property($0, kAudioProcessPropertyPID, 0) ?? 0) == pid }
}

@inline(__always)
func softLimit(_ value: Float) -> Float {
    let threshold: Float = 0.92
    if value > threshold {
        return threshold + (1 - threshold) * tanh((value - threshold) / (1 - threshold))
    }
    if value < -threshold {
        return -threshold - (1 - threshold) * tanh((-value - threshold) / (1 - threshold))
    }
    return value
}

// MARK: - TCC

let tccHandle: UnsafeMutableRawPointer? = {
    let paths = [
        "/System/Library/PrivateFrameworks/TCC.framework/Versions/A/TCC",
        "/System/Library/PrivateFrameworks/TCC.framework/TCC",
    ]
    for path in paths {
        if let handle = dlopen(path, RTLD_NOW) {
            return handle
        }
    }
    return nil
}()

typealias TCCPreflight = @convention(c) (CFString, CFDictionary?) -> Int32
typealias TCCRequest = @convention(c) (CFString, CFDictionary?, @escaping @convention(block) (Bool) -> Void) -> Void

let audioCaptureService = "kTCCServiceAudioCapture" as CFString

func preflightPermission() -> String {
    guard let handle = tccHandle,
          let symbol = dlsym(handle, "TCCAccessPreflight") else {
        return "unknown"
    }
    let preflight = unsafeBitCast(symbol, to: TCCPreflight.self)
    switch preflight(audioCaptureService, nil) {
    case 0: return "granted"
    case 1: return "denied"
    default: return "unknown"
    }
}

func requestPermission() -> String {
    let current = preflightPermission()
    if current == "granted" || current == "denied" {
        return current
    }
    guard let handle = tccHandle,
          let symbol = dlsym(handle, "TCCAccessRequest") else {
        return "unknown"
    }
    let request = unsafeBitCast(symbol, to: TCCRequest.self)
    let semaphore = DispatchSemaphore(value: 0)
    var granted = false
    request(audioCaptureService, nil) { result in
        granted = result
        semaphore.signal()
    }
    _ = semaphore.wait(timeout: .now() + 60)
    return granted ? "granted" : "denied"
}

// MARK: - Tap

final class AppTap {
    let key: String
    let pids: [pid_t]
    let tapID: AudioObjectID
    let aggregateID: AudioDeviceID
    var procID: AudioDeviceIOProcID?
    let targetGain: UnsafeMutablePointer<Float>
    var appGain: Float

    init?(
        key: String,
        pids: [pid_t],
        appGain: Float,
        masterBoost: Float,
        outputUID: String
    ) {
        let objects = pids.compactMap { processObject(for: $0) }
        guard !objects.isEmpty else {
            return nil
        }

        let description = CATapDescription(stereoMixdownOfProcesses: objects)
        description.uuid = UUID()
        description.isPrivate = true
        description.muteBehavior = .mutedWhenTapped
        description.name = "MacTaskbar \(key)"

        var createdTap = AudioObjectID(kAudioObjectUnknown)
        guard AudioHardwareCreateProcessTap(description, &createdTap) == noErr else {
            return nil
        }

        let aggregateDescription: [String: Any] = [
            kAudioAggregateDeviceNameKey: "MacTaskbar \(key)",
            kAudioAggregateDeviceUIDKey: UUID().uuidString,
            kAudioAggregateDeviceMainSubDeviceKey: outputUID,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outputUID]],
            kAudioAggregateDeviceTapListKey: [[
                kAudioSubTapUIDKey: description.uuid.uuidString,
                kAudioSubTapDriftCompensationKey: true,
            ]],
        ]

        var createdAggregate = AudioDeviceID(kAudioObjectUnknown)
        guard AudioHardwareCreateAggregateDevice(aggregateDescription as CFDictionary, &createdAggregate) == noErr else {
            AudioHardwareDestroyProcessTap(createdTap)
            return nil
        }

        self.key = key
        self.pids = Array(Set(pids)).sorted()
        self.tapID = createdTap
        self.aggregateID = createdAggregate
        self.appGain = appGain
        self.targetGain = UnsafeMutablePointer<Float>.allocate(capacity: 1)
        self.targetGain.pointee = min(max(appGain * masterBoost, 0), 1.5)

        var currentGain = self.targetGain.pointee
        let gainPointer = self.targetGain
        var proc: AudioDeviceIOProcID?
        let createStatus = AudioDeviceCreateIOProcIDWithBlock(&proc, createdAggregate, nil) {
            _, inputData, _, outputData, _ in
            let inputs = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: inputData))
            let outputs = UnsafeMutableAudioBufferListPointer(outputData)
            let target = gainPointer.pointee

            for buffer in outputs {
                if let data = buffer.mData {
                    memset(data, 0, Int(buffer.mDataByteSize))
                }
            }

            guard let input = inputs.first, let inputDataPointer = input.mData else {
                currentGain = target
                return
            }

            let inputCount = Int(input.mDataByteSize) / MemoryLayout<Float>.size
            let inputSamples = inputDataPointer.bindMemory(to: Float.self, capacity: inputCount)
            let frames = max(inputCount / 2, 1)

            if outputs.count == 2,
               let leftData = outputs[0].mData,
               let rightData = outputs[1].mData {
                let leftCount = Int(outputs[0].mDataByteSize) / MemoryLayout<Float>.size
                let rightCount = Int(outputs[1].mDataByteSize) / MemoryLayout<Float>.size
                let left = leftData.bindMemory(to: Float.self, capacity: leftCount)
                let right = rightData.bindMemory(to: Float.self, capacity: rightCount)
                let usableFrames = min(frames, min(leftCount, rightCount))
                let step = (target - currentGain) / Float(max(usableFrames, 1))
                for index in 0..<usableFrames {
                    currentGain += step
                    let gain = currentGain
                    left[index] = softLimit(inputSamples[index * 2] * gain)
                    right[index] = softLimit(inputSamples[index * 2 + 1] * gain)
                }
            } else if let output = outputs.first, let outputData = output.mData {
                let outputCount = Int(output.mDataByteSize) / MemoryLayout<Float>.size
                let outputSamples = outputData.bindMemory(to: Float.self, capacity: outputCount)
                let channels = max(Int(output.mNumberChannels), 1)
                let usableFrames = min(frames, outputCount / channels)
                let step = (target - currentGain) / Float(max(usableFrames, 1))
                for frame in 0..<usableFrames {
                    currentGain += step
                    let gain = currentGain
                    if channels >= 2 {
                        outputSamples[frame * channels] = softLimit(inputSamples[frame * 2] * gain)
                        outputSamples[frame * channels + 1] = softLimit(inputSamples[frame * 2 + 1] * gain)
                        for channel in 2..<channels {
                            outputSamples[frame * channels + channel] = 0
                        }
                    } else {
                        let mono = (inputSamples[frame * 2] + inputSamples[frame * 2 + 1]) * 0.5
                        outputSamples[frame] = softLimit(mono * gain)
                    }
                }
            }

            currentGain = target
        }

        guard createStatus == noErr, let createdProc = proc else {
            AudioHardwareDestroyAggregateDevice(createdAggregate)
            AudioHardwareDestroyProcessTap(createdTap)
            self.targetGain.deallocate()
            return nil
        }

        self.procID = createdProc
        let startStatus = AudioDeviceStart(createdAggregate, createdProc)
        if startStatus != noErr {
            AudioDeviceDestroyIOProcID(createdAggregate, createdProc)
            AudioHardwareDestroyAggregateDevice(createdAggregate)
            AudioHardwareDestroyProcessTap(createdTap)
            self.targetGain.deallocate()
            return nil
        }
    }

    func setGain(_ gain: Float, masterBoost: Float) {
        appGain = gain
        targetGain.pointee = min(max(gain * masterBoost, 0), 1.5)
    }

    func destroy() {
        if let procID {
            AudioDeviceStop(aggregateID, procID)
            AudioDeviceDestroyIOProcID(aggregateID, procID)
        }
        AudioHardwareDestroyAggregateDevice(aggregateID)
        AudioHardwareDestroyProcessTap(tapID)
        targetGain.deallocate()
    }
}

// MARK: - State

var taps: [String: AppTap] = [:]
var appGains: [String: Float] = [:]
var masterBoost: Float = 1.0
var permission: String = preflightPermission()

func send(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object),
          let line = String(data: data, encoding: .utf8) else {
        return
    }
    print(line)
    fflush(stdout)
}

func log(_ message: String) {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
}

func teardown(_ key: String) {
    guard let tap = taps.removeValue(forKey: key) else { return }
    tap.destroy()
}

func teardownAll() {
    for key in Array(taps.keys) {
        teardown(key)
    }
}

func ensureTap(key: String, pids: [pid_t], gain: Float) -> String? {
    guard permission == "granted" else {
        return "permission:\(permission)"
    }
    guard let outputUID = defaultOutputUID() else {
        return "sin dispositivo de salida"
    }

    let normalizedPids = Array(Set(pids)).sorted()
    if let existing = taps[key] {
        if existing.pids == normalizedPids {
            existing.setGain(gain, masterBoost: masterBoost)
            return nil
        }
        teardown(key)
    }

    guard gain != 1.0 || masterBoost != 1.0 else {
        return nil
    }

    guard let tap = AppTap(
        key: key,
        pids: normalizedPids,
        appGain: gain,
        masterBoost: masterBoost,
        outputUID: outputUID
    ) else {
        return "no se pudo crear el tap (¿la app está reproduciendo audio?)"
    }

    taps[key] = tap
    return nil
}

func syncBoost() {
    for tap in taps.values {
        tap.setGain(tap.appGain, masterBoost: masterBoost)
    }
    for (key, gain) in appGains {
        if gain == 1.0 && masterBoost == 1.0 {
            teardown(key)
        }
    }
}

// MARK: - Loop

send(["event": "ready", "permission": permission])

while let line = readLine() {
    guard let data = line.data(using: .utf8),
          let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let command = object["cmd"] as? String else {
        send(["ok": false, "error": "comando inválido"])
        continue
    }

    switch command {
    case "permission":
        permission = requestPermission()
        send(["ok": permission == "granted", "permission": permission])

    case "set":
        let key = object["key"] as? String ?? ""
        let pid = pid_t(object["pid"] as? Int ?? 0)
        let gain = Float(object["gain"] as? Double ?? 1.0)
        let pids: [pid_t] = (object["pids"] as? [Int])?.map(pid_t.init) ?? [pid]
        guard !key.isEmpty, !pids.isEmpty else {
            send(["ok": false, "error": "key o pids inválidos"])
            continue
        }
        appGains[key] = gain
        if gain == 1.0 && masterBoost == 1.0 {
            teardown(key)
            send(["ok": true, "taps": taps.count, "active": false])
            continue
        }
        if let error = ensureTap(key: key, pids: pids, gain: gain) {
            send(["ok": false, "error": error, "permission": permission, "taps": taps.count])
        } else {
            send(["ok": true, "taps": taps.count, "active": taps[key] != nil])
        }

    case "master":
        masterBoost = min(max(Float(object["boost"] as? Double ?? 1.0), 1.0), 1.5)
        syncBoost()
        send(["ok": true, "boost": Double(masterBoost), "taps": taps.count])

    case "stop":
        teardownAll()
        send(["ok": true])
        exit(0)

    case "status":
        send([
            "ok": true,
            "permission": permission,
            "boost": Double(masterBoost),
            "taps": Array(taps.keys),
        ])

    default:
        send(["ok": false, "error": "comando desconocido"])
    }
}

teardownAll()
