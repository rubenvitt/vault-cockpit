import AVFAudio
import WatchLink

/// Aufnahme mit dem Mikrofon der Uhr. Komprimiert, weil sie über Bluetooth zum iPhone geht.
@MainActor
final class WatchRecorder: MemoRecorder {
    enum Failure: LocalizedError {
        case noPermission, noMicrophone

        var errorDescription: String? {
            switch self {
            case .noPermission: "Laterne darf das Mikrofon nicht benutzen. Das lässt sich in den Einstellungen der Uhr ändern."
            case .noMicrophone: "Die Aufnahme ließ sich nicht starten."
            }
        }
    }

    private var recorder: AVAudioRecorder?

    func start(recordingTo file: URL) async throws {
        guard await AVAudioApplication.requestRecordPermission() else { throw Failure.noPermission }
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .default)
        try session.setActive(true)
        let recorder = try AVAudioRecorder(url: file, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: 16_000,
            AVNumberOfChannelsKey: 1,
            AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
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
}
