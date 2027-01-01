import Foundation
import Observation

/// Mikrofon der Uhr; Tests nehmen eine Attrappe.
@MainActor
public protocol MemoRecorder: AnyObject {
    /// Beginnt eine Aufnahme in `file`; wirft, wenn Mikrofon oder Erlaubnis fehlt.
    func start(recordingTo file: URL) async throws
    func stop()
}

/// Bringt Aufnahmen zum iPhone; das System hält sie, bis es erreichbar ist.
@MainActor
public protocol MemoCourier: AnyObject {
    /// Erst nach dem Verbindungsaufbau lässt sich senden.
    var isReady: Bool { get }
    /// IDs, die schon unterwegs sind.
    var underway: Set<String> { get }
    func send(_ file: URL, memo: SpokenMemo)
}

/// Aufnahmen auf der Uhr. Jede liegt als Datei da und wird erst gelöscht, wenn sie auf dem iPhone ist.
@MainActor
@Observable
public final class MemoStore {
    /// Stand der letzten Aufnahme.
    public enum Status: Equatable, Sendable {
        case sending, arrived
        case understood(String)
        case problem(String)
    }

    public private(set) var recording: SpokenMemo?
    /// Noch nicht auf dem iPhone, älteste zuerst.
    public private(set) var waiting: [SpokenMemo] = []
    public private(set) var status: Status?
    /// Die Aufnahme ließ sich nicht starten.
    public private(set) var error: String?

    private let recorder: MemoRecorder
    private let courier: MemoCourier
    private let directory: URL
    private let now: () -> Date
    private let limit: TimeInterval
    private var lastID: String?
    private var starting = false

    /// `limit`: Danach endet eine vergessene Aufnahme von selbst.
    public init(recorder: MemoRecorder, courier: MemoCourier, directory: URL, limit: TimeInterval = 600, now: @escaping () -> Date = { Date() }) {
        self.recorder = recorder
        self.courier = courier
        self.directory = directory
        self.limit = limit
        self.now = now
        waiting = stored()
    }

    /// `Application Support/Aufnahmen`.
    public static var defaultDirectory: URL {
        let base = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        return base.appending(path: "Aufnahmen", directoryHint: .isDirectory)
    }

    /// Ein Tipp beginnt, der nächste beendet und schickt ab.
    public func toggle() async {
        if recording == nil { await begin() } else { finish() }
    }

    /// Beginnt eine Aufnahme; eine laufende geht weiter.
    public func begin() async {
        guard recording == nil, !starting else { return }
        starting = true
        defer { starting = false }
        error = nil
        let memo = SpokenMemo(created: now())
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try await recorder.start(recordingTo: file(memo))
        } catch {
            try? FileManager.default.removeItem(at: file(memo))
            self.error = error.localizedDescription
            return
        }
        recording = memo
        status = nil
        let limit = limit
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(limit))
            if self?.recording == memo { self?.finish() }
        }
    }

    /// Beendet und schickt ab, auch wenn ein Anruf die Aufnahme unterbricht.
    public func finish() {
        guard let memo = recording else { return }
        recorder.stop()
        recording = nil
        // Ein Doppeltipp aus Versehen ist keine Aufnahme.
        if now().timeIntervalSince(memo.created) < 0.5 {
            try? FileManager.default.removeItem(at: file(memo))
            return
        }
        lastID = memo.id
        status = .sending
        sendWaiting()
    }

    /// Schickt alles, was noch hier liegt und nicht schon unterwegs ist (nach einer Aufnahme, beim Start, im Vordergrund).
    public func sendWaiting() {
        waiting = stored().filter { $0.id != recording?.id }
        guard courier.isReady else { return }
        let underway = courier.underway
        for memo in waiting where !underway.contains(memo.id) { courier.send(file(memo), memo: memo) }
    }

    /// Die Übertragung ist zu Ende. Mit Fehler bleibt die Aufnahme liegen und geht beim nächsten Mal raus.
    public func transferred(_ memo: SpokenMemo, error: Error?) {
        guard error == nil else { return }
        try? FileManager.default.removeItem(at: file(memo))
        waiting.removeAll { $0.id == memo.id }
        if memo.id == lastID, status == .sending { status = .arrived }
    }

    public func received(_ receipt: MemoReceipt) {
        guard receipt.id == lastID, recording == nil else { return }
        if let text = receipt.text { status = .understood(text) } else if let problem = receipt.problem { status = .problem(problem) }
    }

    /// Zeit und ID stehen im Dateinamen; so findet auch ein Neustart nach einem Absturz die Aufnahme.
    public func file(_ memo: SpokenMemo) -> URL {
        directory.appending(path: "\(Int64(memo.created.timeIntervalSince1970 * 1000))_\(memo.id).caf")
    }

    private func stored() -> [SpokenMemo] {
        ((try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? [])
            .filter { $0.pathExtension == "caf" }
            .compactMap { file in
                let parts = file.deletingPathExtension().lastPathComponent.split(separator: "_")
                guard parts.count == 2, let time = Int64(parts[0]), UUID(uuidString: String(parts[1])) != nil else { return nil }
                return SpokenMemo(id: String(parts[1]), created: Date(timeIntervalSince1970: Double(time) / 1000))
            }
            .sorted { $0.created < $1.created }
    }
}
