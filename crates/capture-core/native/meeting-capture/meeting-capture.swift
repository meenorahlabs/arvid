// meeting-capture.swift — pure meeting-audio capture sidecar.
//
// Captures the mic (you) and/or a system-wide Core Audio tap (remote/call output
// — Teams/Meet/Zoom/YouTube, i.e. anything playing through system output), summed
// to mono, resampled to 24 kHz, emitted as raw little-endian Int16 PCM on STDOUT.
//
// KEY DESIGN: the mic is captured on its OWN device IOProc which runs continuously
// (a real input device clocks itself), so the mic is ALWAYS captured — even in
// total silence (voice notes). The system tap runs on a SEPARATE tap-only
// aggregate; its mono samples go into a ring buffer and are mixed into the
// mic-driven output whenever present. (A single aggregate of mic+tap is gated by
// the tap's clock — it produces nothing until system audio plays — which is the
// bug this design fixes.) With includeMic=false, the tap drives output directly.
//
// PUBLIC CONTRACT (see README.md):
//   stdin : {"includeMic": true, "micDeviceUID": "<uid or omitted>"}
//   stdout: raw PCM, 24000 Hz, 1 ch, Int16 little-endian, no framing
//   stderr: one JSON object per line: {"event":"started"|"stopped"} /
//           {"event":"error","reason":"<code>"} / {"event":"levels","peak":0.0}
//
// Knows NOTHING about arvid, Fly, the gateway, tokens, or WebSockets. macOS 14.2+.
import Foundation
import CoreAudio
import AVFoundation

let TARGET_RATE = 24000.0

// ---- stderr JSON status helper ----
let errH = FileHandle.standardError
let emitLock = NSLock()
func emit(_ obj: [String: Any]) {
    guard let d = try? JSONSerialization.data(withJSONObject: obj) else { return }
    // Lock: status lines are emitted from several queues (level timer, device
    // watcher, teardown) — serialize so two lines can't interleave on stderr.
    emitLock.lock(); defer { emitLock.unlock() }
    errH.write(d); errH.write("\n".data(using: .utf8)!)
}
func die(_ reason: String) -> Never { emit(["event": "error", "reason": reason]); exit(1) }

guard #available(macOS 14.2, *) else { die("needs-macos-14.2") }

// ---- options (one JSON line on stdin, optional) ----
struct Options: Decodable { var includeMic: Bool?; var micDeviceUID: String? }
var includeMic = true
var micUIDOverride: String? = nil
if let line = readLine(strippingNewline: true), let data = line.data(using: .utf8),
   let opts = try? JSONDecoder().decode(Options.self, from: data) {
    includeMic = opts.includeMic ?? true
    micUIDOverride = opts.micDeviceUID
}

// ---- Core Audio device helpers ----
func defaultInputDeviceID() -> AudioObjectID? {
    var devID = AudioObjectID(0)
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    var addr = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultInputDevice,
        mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &devID) == noErr,
          devID != 0 else { return nil }
    return devID
}
func deviceID(forUID uid: String) -> AudioObjectID? {
    var cfUID = uid as CFString
    var devID = AudioObjectID(kAudioObjectUnknown)
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    var addr = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyTranslateUIDToDevice,
        mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    let status = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr,
        UInt32(MemoryLayout<CFString>.size), &cfUID, &size, &devID)
    guard status == noErr, devID != AudioObjectID(kAudioObjectUnknown) else { return nil }
    return devID
}
func defaultOutputDeviceID() -> AudioObjectID? {
    var devID = AudioObjectID(0)
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    var addr = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultOutputDevice,
        mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &devID) == noErr,
          devID != 0 else { return nil }
    return devID
}
func nominalRate(of dev: AudioObjectID) -> Float64 {
    var r: Float64 = 48000
    var addr = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyNominalSampleRate,
        mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var size = UInt32(MemoryLayout<Float64>.size)
    _ = AudioObjectGetPropertyData(dev, &addr, 0, nil, &size, &r)
    return r
}
func deviceUID(_ dev: AudioObjectID) -> String {
    var addr = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyDeviceUID,
        mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var size = UInt32(MemoryLayout<CFString?>.size)
    // CoreAudio returns a +1-retained CFStringRef; take it via Unmanaged so ARC
    // balances the retain (the naive `&CFString` form leaks / mis-manages it).
    var uid: Unmanaged<CFString>?
    guard AudioObjectGetPropertyData(dev, &addr, 0, nil, &size, &uid) == noErr,
          let cf = uid?.takeRetainedValue() else { return "?" }
    return cf as String
}

/// Sum all channels of an input buffer list to a mono Float array.
func sumMono(_ inData: UnsafePointer<AudioBufferList>) -> [Float] {
    let abl = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: inData))
    guard let first = abl.first else { return [] }
    let firstCh = Int(first.mNumberChannels)
    let frames = firstCh > 0 ? Int(first.mDataByteSize) / (firstCh * MemoryLayout<Float32>.size) : 0
    guard frames > 0 else { return [] }
    var mono = [Float](repeating: 0, count: frames)
    for buf in abl {
        guard let base = buf.mData else { continue }
        let ch = Int(buf.mNumberChannels)
        let p = base.assumingMemoryBound(to: Float32.self)
        if ch <= 1 {
            let n = min(frames, Int(buf.mDataByteSize) / MemoryLayout<Float32>.size)
            for f in 0..<n { mono[f] += p[f] }
        } else {
            let n = min(frames, Int(buf.mDataByteSize) / (ch * MemoryLayout<Float32>.size))
            for f in 0..<n { var a: Float = 0; for c in 0..<ch { a += p[f*ch+c] }; mono[f] += a }
        }
    }
    return mono
}

/// Thread-safe FIFO of mono system-audio samples (tap → mic-IOProc mix).
final class Ring: @unchecked Sendable {
    private let lock = NSLock()
    private var buf: [Float] = []
    private let cap = 24000 // ~0.5s @ 48k — bounds latency if the tap runs ahead
    func push(_ s: [Float]) {
        lock.lock(); defer { lock.unlock() }
        buf.append(contentsOf: s)
        if buf.count > cap { buf.removeFirst(buf.count - cap) }
    }
    /// Drain exactly `n` samples, zero-padded if fewer are available (silence).
    func drain(_ n: Int) -> [Float] {
        lock.lock(); defer { lock.unlock() }
        if buf.count >= n {
            let out = Array(buf[0..<n]); buf.removeFirst(n); return out
        }
        let out = buf + [Float](repeating: 0, count: n - buf.count); buf.removeAll(keepingCapacity: true)
        return out
    }
}
let ring = Ring()

// Watcher state for output-device / sample-rate changes — registered once the
// tap is up (after "started"), torn down in teardownAndExit. Log-only for now.
let deviceWatchQ = DispatchQueue(label: "arvid.meeting.devwatch")
var deviceListenerRemovers: [() -> Void] = []

// ---- system-wide tap (remote / call output) in its OWN tap-only aggregate ----
let tapDesc = CATapDescription(stereoGlobalTapButExcludeProcesses: [])
tapDesc.uuid = UUID(); tapDesc.muteBehavior = .unmuted
tapDesc.name = "ArvidMeetingTap"; tapDesc.isPrivate = true
var tapID = AudioObjectID(kAudioObjectUnknown)
guard AudioHardwareCreateProcessTap(tapDesc, &tapID) == noErr else { die("create-tap") }

let tapAggDesc: [String: Any] = [
    kAudioAggregateDeviceNameKey: "ArvidMeetingTapAgg",
    kAudioAggregateDeviceUIDKey: UUID().uuidString,
    kAudioAggregateDeviceIsPrivateKey: true,
    kAudioAggregateDeviceIsStackedKey: false,
    kAudioAggregateDeviceTapListKey: [[
        kAudioSubTapUIDKey: tapDesc.uuid.uuidString,
        kAudioSubTapDriftCompensationKey: true,
    ]],
    kAudioAggregateDeviceTapAutoStartKey: true,
]
var tapAggID = AudioObjectID(kAudioObjectUnknown)
guard AudioHardwareCreateAggregateDevice(tapAggDesc as CFDictionary, &tapAggID) == noErr else { die("create-aggregate") }
let tapRate = nominalRate(of: tapAggID)

// ---- mic device (if including your voice) ----
var micDevID: AudioObjectID? = nil
if includeMic {
    micDevID = micUIDOverride.flatMap(deviceID(forUID:)) ?? defaultInputDeviceID()
    guard micDevID != nil else { die("no-mic") }
}
// Mic is the master clock when present (always running); else the tap is.
let masterRate = includeMic ? nominalRate(of: micDevID!) : tapRate
// NOTE: assumes mic rate ≈ tap rate (both typically 48k) for 1:1 ring mixing.

let masterSrcFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: masterRate, channels: 1, interleaved: false)!
let dstFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: TARGET_RATE, channels: 1, interleaved: true)!
guard let masterConverter = AVAudioConverter(from: masterSrcFormat, to: dstFormat) else { die("converter") }

let out = FileHandle.standardOutput
final class State: @unchecked Sendable { let lock = NSLock(); var peak: Float = 0 }
let st = State()

/// Resample mono master-rate samples to 24k i16 and write to stdout; track peak.
func emitMono(_ mono: [Float]) {
    guard !mono.isEmpty else { return }
    var localPeak: Float = 0; for v in mono { let a = abs(v); if a > localPeak { localPeak = a } }
    st.lock.lock(); if localPeak > st.peak { st.peak = localPeak }; st.lock.unlock()
    let frames = mono.count
    guard let srcBuf = AVAudioPCMBuffer(pcmFormat: masterSrcFormat, frameCapacity: AVAudioFrameCount(frames)) else { return }
    srcBuf.frameLength = AVAudioFrameCount(frames)
    mono.withUnsafeBufferPointer { src in srcBuf.floatChannelData![0].update(from: src.baseAddress!, count: frames) }
    let outCap = AVAudioFrameCount((Double(frames) * TARGET_RATE / masterRate).rounded(.up) + 16)
    guard let dstBuf = AVAudioPCMBuffer(pcmFormat: dstFormat, frameCapacity: outCap) else { return }
    var fed = false
    var err: NSError?
    masterConverter.convert(to: dstBuf, error: &err) { _, status in
        if fed { status.pointee = .noDataNow; return nil }
        fed = true; status.pointee = .haveData; return srcBuf
    }
    if err != nil { return }
    let n = Int(dstBuf.frameLength)
    guard n > 0, let i16 = dstBuf.int16ChannelData else { return }
    out.write(Data(bytes: i16[0], count: n * MemoryLayout<Int16>.size))
}

var micProc: AudioDeviceIOProcID?
var tapProc: AudioDeviceIOProcID?
let tapQ = DispatchQueue(label: "arvid.meeting.tap.io")
let micQ = DispatchQueue(label: "arvid.meeting.mic.io")

if includeMic {
    // Tap IOProc: system audio → ring (mixed in by the mic IOProc).
    guard AudioDeviceCreateIOProcIDWithBlock(&tapProc, tapAggID, tapQ, { (_, inData, _, _, _) in
        let m = sumMono(inData); if !m.isEmpty { ring.push(m) }
    }) == noErr else { die("create-tap-ioproc") }
    guard AudioDeviceStart(tapAggID, tapProc) == noErr else { die("start-tap") }

    // Mic IOProc (master): always-running → mix in any system audio → output.
    guard AudioDeviceCreateIOProcIDWithBlock(&micProc, micDevID!, micQ, { (_, inData, _, _, _) in
        var mic = sumMono(inData); guard !mic.isEmpty else { return }
        let sys = ring.drain(mic.count)
        for i in 0..<mic.count { mic[i] = (mic[i] + sys[i]) * 0.4 } // mix + tame gain
        emitMono(mic)
    }) == noErr else { die("create-mic-ioproc") }
    guard AudioDeviceStart(micDevID!, micProc) == noErr else { die("start-mic") }
} else {
    // Remote-only: the tap drives output directly.
    guard AudioDeviceCreateIOProcIDWithBlock(&tapProc, tapAggID, tapQ, { (_, inData, _, _, _) in
        var m = sumMono(inData); guard !m.isEmpty else { return }
        for i in 0..<m.count { m[i] *= 0.4 }
        emitMono(m)
    }) == noErr else { die("create-tap-ioproc") }
    guard AudioDeviceStart(tapAggID, tapProc) == noErr else { die("start-tap") }
}

// Keep-alive: play a quiet looping tone through the STANDARD playback path
// (AVAudioEngine, like a media app) so macOS keeps audio output — and therefore
// the tap + mic input IOProc — active from the first second. A raw HAL output
// tone was NOT enough; the normal playback path (what YouTube uses) is. Mic only.
let keepAlive = AVAudioEngine()
let keepAlivePlayer = AVAudioPlayerNode()
if includeMic {
    keepAlive.attach(keepAlivePlayer)
    let fmt = keepAlive.mainMixerNode.outputFormat(forBus: 0)
    keepAlive.connect(keepAlivePlayer, to: keepAlive.mainMixerNode, format: fmt)
    let frames = AVAudioFrameCount(fmt.sampleRate * 0.5)
    if let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: frames) {
        buf.frameLength = frames
        if let chans = buf.floatChannelData {
            let inc = 2.0 * Float.pi * 440.0 / Float(fmt.sampleRate)
            for c in 0..<Int(fmt.channelCount) {
                var ph: Float = 0
                for i in 0..<Int(frames) { chans[c][i] = sin(ph) * 0.0008; ph += inc }
            }
        }
        try? keepAlive.start()
        keepAlivePlayer.scheduleBuffer(buf, at: nil, options: .loops, completionHandler: nil)
        keepAlivePlayer.play()
    }
}

emit(["event": "started"])

// Device / sample-rate WATCHER (log-only). The tap follows the system OUTPUT
// device, whose rate/format can change mid-session (e.g. AirPods connect →
// 44.1 kHz) while the converter above stays fixed at the startup rate. We do
// NOT rebuild it here (that's the actual fix) — we only record the change so a
// silent garble like MEE-34 finally leaves a trace.
func watchProperty(_ obj: AudioObjectID, _ selector: AudioObjectPropertySelector,
                   _ handler: @escaping () -> Void) {
    var addr = AudioObjectPropertyAddress(
        mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    let block: AudioObjectPropertyListenerBlock = { _, _ in handler() }
    if AudioObjectAddPropertyListenerBlock(obj, &addr, deviceWatchQ, block) == noErr {
        deviceListenerRemovers.append {
            var a = AudioObjectPropertyAddress(
                mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
            AudioObjectRemovePropertyListenerBlock(obj, &a, deviceWatchQ, block)
        }
    }
}
// Default system OUTPUT device switched — the tap now follows a new device.
watchProperty(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice) {
    let dev = defaultOutputDeviceID() ?? AudioObjectID(0)
    emit(["event": "device_change",
          "outputUID": dev != 0 ? deviceUID(dev) : "?",
          "outputRate": dev != 0 ? nominalRate(of: dev) : 0.0,
          "tapRate": nominalRate(of: tapAggID),
          "assumedRate": masterRate])
}
// The tap aggregate's own nominal rate changed out from under the fixed converter.
watchProperty(tapAggID, kAudioDevicePropertyNominalSampleRate) {
    emit(["event": "rate_change",
          "tapRate": nominalRate(of: tapAggID),
          "assumedRate": masterRate])
}

// periodic level heartbeat (~10 Hz) for the host's input meter
let levelTimer = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "arvid.meeting.levels"))
levelTimer.schedule(deadline: .now() + 0.1, repeating: 0.1)
levelTimer.setEventHandler {
    st.lock.lock(); let p = st.peak; st.peak = 0; st.lock.unlock()
    emit(["event": "levels", "peak": Double(p)])
}
levelTimer.resume()

// Idempotent teardown (Apple's required order) — MUST run on any exit so the
// system-wide tap is never left orphaned in coreaudiod.
let teardownLock = NSLock()
var didTeardown = false
func teardownAndExit(_ code: Int32) -> Never {
    teardownLock.lock()
    if didTeardown { teardownLock.unlock(); exit(code) }
    didTeardown = true
    teardownLock.unlock()
    levelTimer.cancel()
    for remove in deviceListenerRemovers { remove() }
    if let mp = micProc, let md = micDevID { AudioDeviceStop(md, mp); AudioDeviceDestroyIOProcID(md, mp) }
    if let tp = tapProc { AudioDeviceStop(tapAggID, tp); AudioDeviceDestroyIOProcID(tapAggID, tp) }
    keepAlive.stop()
    AudioHardwareDestroyAggregateDevice(tapAggID)
    AudioHardwareDestroyProcessTap(tapID)
    emit(["event": "stopped"])
    exit(code)
}

// Layer 1: catch every catchable termination signal and tear down cleanly.
let sigQueue = DispatchQueue(label: "arvid.meeting.sig")
var signalSources: [DispatchSourceSignal] = []
for sig in [SIGTERM, SIGINT, SIGHUP] {
    signal(sig, SIG_IGN)
    let src = DispatchSource.makeSignalSource(signal: sig, queue: sigQueue)
    src.setEventHandler { teardownAndExit(0) }
    src.resume()
    signalSources.append(src)
}

// Layer 2: run until stdin EOF — clean Stop (host closes stdin) AND parent death
// (pipe closes when the app exits/crashes).
let stdinH = FileHandle.standardInput
while true {
    let d = stdinH.availableData
    if d.isEmpty { break }
}
teardownAndExit(0)
