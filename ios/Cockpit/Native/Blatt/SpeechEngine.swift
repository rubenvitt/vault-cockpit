import AVFAudio
import CockpitShared
import CoreMedia
import Speech

/// Aufnahme mit dem Mikrofon, Text mit der Spracherkennung des Geräts (`SpeechAnalyzer`). Nichts
/// verlässt das iPhone; nur das Sprachmodell lädt iOS beim ersten Mal von Apple.
@MainActor
final class SpeechEngine: DictationEngine {
    enum Failure: LocalizedError {
        case noPermission, noMicrophone, noLanguage, modelMissing

        var errorDescription: String? {
            switch self {
            case .noPermission: "Laterne darf das Mikrofon nicht benutzen. Das lässt sich in den iOS-Einstellungen unter Laterne ändern."
            case .noMicrophone: "Die Aufnahme ließ sich nicht starten."
            case .noLanguage: "Dieses Gerät kann Deutsch nicht selbst erkennen."
            case .modelMissing: "Das Sprachmodell fehlt noch. Es lädt einmal mit Netz, dann entsteht der Text von selbst."
            }
        }
    }

    private var recorder: AVAudioRecorder?

    func start(recordingTo file: URL) async throws {
        guard await AVAudioApplication.requestRecordPermission() else { throw Failure.noPermission }
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .default)
        try session.setActive(true)
        // Unkomprimiert: Bricht die App mitten im Satz ab, bleibt die Datei lesbar.
        let recorder = try AVAudioRecorder(url: file, settings: [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: 16_000,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16,
        ])
        guard recorder.record() else {
            stop()
            throw Failure.noMicrophone
        }
        self.recorder = recorder
    }

    func stop() {
        recorder?.stop()
        recorder = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    func transcribe(_ file: URL) async throws -> String {
        try await Self.transcribe(file, german: Locale(identifier: "de_DE"))
    }

    nonisolated static func transcribe(_ file: URL, german: Locale) async throws -> String {
        let audio = try AVAudioFile(forReading: file)
        guard audio.length > 0 else { return "" }
        if SpeechTranscriber.isAvailable, let locale = await SpeechTranscriber.supportedLocale(equivalentTo: german) {
            let module = SpeechTranscriber(locale: locale, preset: .transcription)
            return try await run(module, audio) { try await collect(module.results) { String($0.text.characters) } }
        }
        // Geräte ohne das neue Modell: die Diktierfunktion, ebenfalls auf dem Gerät.
        guard let locale = await DictationTranscriber.supportedLocale(equivalentTo: german) else { throw Failure.noLanguage }
        let module = DictationTranscriber(locale: locale, preset: .longDictation)
        return try await run(module, audio) { try await collect(module.results) { String($0.text.characters) } }
    }

    private nonisolated static func run(_ module: any SpeechModule, _ audio: AVAudioFile, results: @escaping @Sendable () async throws -> String) async throws -> String {
        do {
            if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) { try await request.downloadAndInstall() }
        } catch {
            throw Failure.modelMissing
        }
        let analyzer = SpeechAnalyzer(modules: [module])
        async let text = results()
        if let end = try await analyzer.analyzeSequence(from: audio) {
            try await analyzer.finalizeAndFinish(through: end)
        } else {
            await analyzer.cancelAndFinishNow()
        }
        return try await text
    }

    private nonisolated static func collect<S: AsyncSequence>(_ results: S, _ text: (S.Element) -> String) async throws -> String {
        var all = ""
        for try await result in results { all += text(result) }
        return all
    }
}

@MainActor
enum DictationEngines {
    static func current() -> DictationEngine {
        #if DEBUG
        // Simulator ohne Spracherkennung: `-DictationDemo "Text"` liefert diesen Text.
        if let text = UserDefaults.standard.string(forKey: "DictationDemo") { return DemoDictation(text: text) }
        #endif
        return SpeechEngine()
    }
}

#if DEBUG
@MainActor
private final class DemoDictation: DictationEngine {
    let text: String
    init(text: String) { self.text = text }
    func start(recordingTo file: URL) async throws { try Data().write(to: file) }
    func stop() {}
    func transcribe(_ file: URL) async throws -> String { text }
}
#endif
