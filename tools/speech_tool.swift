// speech-tool: turns a spoken answer into text for memoir mode. Compiled automatically by speech.py.
//
//   speech-tool transcribe <file.wav> <locale>   one JSON line: {"text", "locale"} or {"error", "message"}
//   speech-tool locales                          {"locales": [{"id", "onDevice"}], "auth": "authorized"}
//
// Recognition always runs on this Mac (requiresOnDeviceRecognition): if a language
// isn't installed for on-device dictation, it says so instead of using Apple's
// servers. It reads the audio file it is given and nothing else.
//
// Permission: macOS asks the "responsible" app, normally the one that started Life
// Atlas (Terminal, iTerm...). Those apps don't carry a Speech Recognition usage text,
// so macOS would refuse and stop this program. It therefore restarts itself as its own
// responsible process (see runOnOwnBehalf), and macOS asks once for "speech-tool"
// itself, showing the NSSpeechRecognitionUsageDescription that speech.py embeds from
// tools/speech-tool-Info.plist (-sectcreate __TEXT __info_plist).

import AVFoundation
import Darwin
import Foundation
import Speech

let settingsPath = "System Settings › Privacy & Security › Speech Recognition"
let dictationPath = "System Settings › Keyboard › Dictation"

func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object,
                                                 options: [.sortedKeys, .withoutEscapingSlashes]),
          let line = String(data: data, encoding: .utf8) else { return }
    print(line)
}

func fail(_ code: String, _ message: String, detail: String? = nil, status: Int32 = 1) -> Never {
    var out: [String: Any] = ["error": code, "message": message]
    if let detail = detail { out["detail"] = detail }
    emit(out)
    exit(status)
}

// The result and authorization callbacks arrive on the main queue, which only runs
// while the main run loop does. The timer keeps the run loop from returning at once
// (and spinning) when it has nothing else to wait for.
let keepAlive = Timer(timeInterval: 1, repeats: true) { _ in }
RunLoop.main.add(keepAlive, forMode: .default)

func wait(seconds: TimeInterval, until done: () -> Bool) {
    let deadline = Date(timeIntervalSinceNow: seconds)
    while !done() && Date() < deadline {
        _ = RunLoop.main.run(mode: .default, before: min(deadline, Date(timeIntervalSinceNow: 0.25)))
    }
}

func authWord(_ status: SFSpeechRecognizerAuthorizationStatus) -> String {
    switch status {
    case .authorized: return "authorized"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "notDetermined"
    @unknown default: return "unknown"
    }
}

func bcp47(_ locale: Locale) -> String { locale.identifier.replacingOccurrences(of: "_", with: "-") }

func languageName(_ id: String) -> String {
    Locale(identifier: "en_US").localizedString(forIdentifier: id) ?? id
}

func onDevice(_ locale: Locale) -> Bool { SFSpeechRecognizer(locale: locale)?.supportsOnDeviceRecognition ?? false }

/// The supported locale for what the page asked: exact ("de-DE", "de_DE"), or for a bare
/// language ("de") its most likely region (de-DE, en-US, pt-BR), else any installed region.
func resolveLocale(_ requested: String) -> Locale? {
    let key = { (s: String) in s.replacingOccurrences(of: "_", with: "-").lowercased() }
    let want = key(requested)
    let supported = SFSpeechRecognizer.supportedLocales().sorted { bcp47($0) < bcp47($1) }
    if let hit = supported.first(where: { key(bcp47($0)) == want }) { return hit }
    guard !want.contains("-") else { return nil }
    let likely = key(Locale.Language(identifier: want).maximalIdentifier)  // "de-latn-de"
    if let region = likely.split(separator: "-").last,
       let hit = supported.first(where: { key(bcp47($0)) == "\(want)-\(region)" }) {
        return hit
    }
    let sameLanguage = supported.filter { key(bcp47($0)).hasPrefix(want + "-") }
    return sameLanguage.first(where: onDevice) ?? sameLanguage.first
}

func authorize() {
    var status = SFSpeechRecognizer.authorizationStatus()
    if status == .notDetermined {
        // macOS shows its "would like to access Speech Recognition" dialog now (once).
        var answer: SFSpeechRecognizerAuthorizationStatus?
        SFSpeechRecognizer.requestAuthorization { s in DispatchQueue.main.async { answer = s } }
        wait(seconds: 60) { answer != nil }
        status = answer ?? SFSpeechRecognizer.authorizationStatus()
    }
    switch status {
    case .authorized:
        return
    case .notDetermined:
        fail("auth_pending", "Your Mac is asking whether Life Atlas may use Speech Recognition. Click OK "
             + "in that window (or turn it on in \(settingsPath)), then try again.")
    case .restricted:
        fail("auth_restricted", "Speech Recognition is switched off on this Mac by a restriction "
             + "(Screen Time or a device profile), so your answer can't be turned into text. Whoever "
             + "manages this Mac can allow it in \(settingsPath).")
    default:
        fail("auth_denied", "Life Atlas isn't allowed to use Speech Recognition yet. Open \(settingsPath) "
             + "and turn it on for the app that runs Life Atlas (for example Terminal), then try again. "
             + "Your recordings are still only transcribed on this Mac.")
    }
}

/// A plain-English explanation for a recognition error.
func explain(_ error: Error, language: String) -> (String, String) {
    let e = error as NSError
    switch (e.domain, e.code) {
    case ("kAFAssistantErrorDomain", 1110), ("kAFAssistantErrorDomain", 1107):
        return ("no_speech", "No speech was heard in the recording. Check that the right microphone is "
                + "selected, speak a little closer to it, and try again.")
    case ("kLSRErrorDomain", 201):
        return ("dictation_off", "Dictation is turned off on this Mac, and Life Atlas needs it to turn speech "
                + "into text. Turn it on in \(dictationPath), then try again. Life Atlas still transcribes "
                + "your recordings on this Mac only.")
    case ("kLSRErrorDomain", 102), ("kLSRErrorDomain", 300), ("kAFAssistantErrorDomain", 1700):
        return ("not_on_device", "This Mac doesn't have \(language) installed for on-device dictation. "
                + "Open \(dictationPath), add \(language) under Languages and wait for the download to "
                + "finish, then try again.")
    case (SFSpeechErrorDomain, 2):
        return ("unreadable_audio", "The recording couldn't be read. Please try recording again.")
    default:
        return ("recognition_failed", "Your answer couldn't be turned into text this time. Please try again.")
    }
}

func transcribe(path: String, requested: String) -> Never {
    let url = URL(fileURLWithPath: path)
    guard FileManager.default.isReadableFile(atPath: path) else {
        fail("no_file", "The recording didn't arrive. Please try recording again.")
    }

    // Check the audio before asking for any permission.
    let duration: Double
    do {
        let file = try AVAudioFile(forReading: url)
        duration = Double(file.length) / file.fileFormat.sampleRate
    } catch {
        fail("unreadable_audio", "The recording couldn't be read as audio (a WAV file was expected). "
             + "Please try recording again.", detail: "\(error)")
    }
    if duration < 0.3 {
        fail("empty_audio", "The recording is empty. Hold the button a little longer while you speak.")
    }

    guard let locale = resolveLocale(requested), let recognizer = SFSpeechRecognizer(locale: locale) else {
        fail("unsupported_locale", "Your Mac can't take dictation in \(languageName(requested)), so this "
             + "answer can't be turned into text. Choose another language and try again.")
    }
    let id = bcp47(locale)
    let language = languageName(id)
    guard recognizer.supportsOnDeviceRecognition else {
        fail("not_on_device", "This Mac can't yet turn \(language) speech into text on its own, and Life "
             + "Atlas never sends recordings to Apple's servers. To add it, open \(dictationPath), add "
             + "\(language) under Languages and wait for the download to finish, then try again.")
    }

    authorize()

    let request = SFSpeechURLRecognitionRequest(url: url)
    request.requiresOnDeviceRecognition = true  // never Apple's servers
    request.shouldReportPartialResults = false
    request.taskHint = .dictation
    if #available(macOS 13, *) { request.addsPunctuation = true }

    var text: String?
    var failure: Error?
    var finished = false
    let task = recognizer.recognitionTask(with: request) { result, error in
        if let result = result, result.isFinal {
            text = result.bestTranscription.formattedString
            finished = true
        }
        if let error = error {
            failure = error
            finished = true
        }
    }
    // On-device recognition runs several times faster than real time on Apple silicon;
    // this leaves room for older Intel Macs and a busy machine.
    wait(seconds: min(600, 60 + 2 * duration)) { finished }
    if !finished {
        task.cancel()
        fail("timeout", "Turning your answer into text took too long. Please try again, perhaps with a "
             + "shorter answer.", detail: String(format: "%.0f s of audio", duration))
    }
    if let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty {
        emit(["text": text, "locale": id])
        exit(0)
    }
    if let error = failure {
        let (code, message) = explain(error, language: language)
        let e = error as NSError
        fail(code, message, detail: "\(e.domain) \(e.code): \(e.localizedDescription)")
    }
    fail("no_speech", "No speech was heard in the recording. Check that the right microphone is selected, "
         + "speak a little closer to it, and try again.")
}

func listLocales() -> Never {
    let locales = SFSpeechRecognizer.supportedLocales()
        .map { ["id": bcp47($0), "onDevice": onDevice($0)] as [String: Any] }
        .sorted { ($0["id"] as! String) < ($1["id"] as! String) }
    emit(["locales": locales, "auth": authWord(SFSpeechRecognizer.authorizationStatus())])
    exit(0)
}

/// Run this same command again as a child that is responsible for itself (the way
/// terminals and IDEs launch programs that need their own permissions), pass its
/// output through and exit with its status. Returns only if that isn't possible, and
/// then the command runs here, under the parent app.
func runOnOwnBehalf() {
    typealias Disclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
    let marker = "LIFEATLAS_SPEECH_OWN"
    guard getenv(marker) == nil, let exe = Bundle.main.executablePath,
          let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim")
    else { return }
    var attr: posix_spawnattr_t?
    posix_spawnattr_init(&attr)
    defer { posix_spawnattr_destroy(&attr) }
    guard unsafeBitCast(sym, to: Disclaim.self)(&attr, 1) == 0 else { return }
    setenv(marker, "1", 1)
    var argv: [UnsafeMutablePointer<CChar>?] = CommandLine.arguments.map { strdup($0) } + [nil]
    var pid: pid_t = 0
    guard posix_spawn(&pid, exe, nil, &attr, &argv, environ) == 0 else {
        unsetenv(marker)
        return
    }
    var status: Int32 = 0
    while waitpid(pid, &status, 0) == -1 && errno == EINTR {}
    if status & 0x7f == 0 { exit((status >> 8) & 0xff) }
    fail("helper_stopped", "macOS stopped the dictation helper before it could turn your answer into text. "
         + "If it asked about Speech Recognition, allow it in \(settingsPath), then try again.",
         detail: "signal \(status & 0x7f)")
}

let args = CommandLine.arguments
switch (args.count, args.count > 1 ? args[1] : "") {
case (4, "transcribe"):
    runOnOwnBehalf()
    transcribe(path: args[2], requested: args[3])
case (2, "locales"):
    runOnOwnBehalf()
    listLocales()
default:
    fail("usage", "usage: speech-tool transcribe <file.wav> <locale> | speech-tool locales", status: 2)
}
