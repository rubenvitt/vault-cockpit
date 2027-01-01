import Foundation
import Observation

/// Nimmt auf und schreibt mit; die App nimmt Mikrofon und Spracherkennung des Geräts, Tests eine
/// Attrappe.
@MainActor
public protocol DictationEngine: AnyObject {
    /// Beginnt eine Aufnahme in `file`; wirft, wenn Mikrofon oder Erlaubnis fehlt.
    func start(recordingTo file: URL) async throws
    func stop()
    /// Text der Aufnahme, auf dem Gerät erkannt. Leer: nichts verstanden.
    func transcribe(_ file: URL) async throws -> String
}

/// Sprechen statt tippen: Erst liegt die Aufnahme als Datei auf dem Gerät, dann entsteht der Text.
/// Die Aufnahme wird erst gelöscht, wenn der Text dauerhaft abgelegt ist. Klappt die Erkennung
/// nicht, bleibt sie in `pending` und lässt sich anhören, neu versuchen oder löschen.
@MainActor
@Observable
public final class DictationStore {
    public struct Recording: Codable, Equatable, Identifiable, Sendable {
        /// Zugleich Erfassungs-ID: Zweimal erkannt wird trotzdem nur einmal angelegt.
        public let id: String
        public let created: Date
        /// Textfeld eines Bogens (`Draft.id`, `SheetBlock.id`); nil = Schnelleingabe.
        public var draftID: String?
        public var blockID: String?
        public var error: String?
        /// Nichts verstanden: noch einmal erkennen brächte dasselbe.
        public var isSilent: Bool?
        /// Auf der Uhr gesprochen.
        public var fromWatch: Bool?
    }

    public private(set) var recording: Recording?
    public private(set) var transcribing: String?
    /// Aufnahmen ohne Text, älteste zuerst.
    public private(set) var pending: [Recording] = []
    public private(set) var error: String?

    /// Legt den Text ab; `true` erst, wenn er dauerhaft gespeichert ist.
    @ObservationIgnored public var deliver: (@MainActor (Recording, String) -> Bool)?

    /// Ergebnis einer Aufnahme: ihr abgelegter Text, oder nil und `error` sagt warum.
    @ObservationIgnored public var onResult: (@MainActor (Recording, String?) -> Void)?

    private let engine: DictationEngine
    private let directory: URL
    private let now: () -> Date
    private var starting = false
    private var resuming = false
    private var resumeAgain = false

    public init(engine: DictationEngine, directory: URL, now: @escaping () -> Date = { Date() }) {
        self.engine = engine
        self.directory = directory
        self.now = now
        pending = Self.stored(in: directory)
    }

    /// `Application Support/Aufnahmen`.
    public nonisolated static var defaultDirectory: URL {
        let base = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        return base.appending(path: "Aufnahmen", directoryHint: .isDirectory)
    }

    public func file(_ recording: Recording) -> URL { directory.appending(path: "\(recording.id).caf") }
    private func info(_ recording: Recording) -> URL { directory.appending(path: "\(recording.id).json") }

    /// Übernimmt eine Aufnahme der Uhr, auch ohne Anmeldung; `resume()` macht Text daraus. Erst der
    /// Ton, dann die Beschreibung: So gibt es nie eine Aufnahme ohne Ton. Anders als am iPhone
    /// Gesprochenes ist sie auch bei gesperrtem Gerät lesbar, denn meist steckt es dann in der Tasche.
    public nonisolated static func deposit(_ source: URL, id: String, created: Date, in directory: URL) throws {
        try prepare(directory)
        let audio = directory.appending(path: "\(id).caf")
        if FileManager.default.fileExists(atPath: audio.path(percentEncoded: false)) { try FileManager.default.removeItem(at: audio) }
        try FileManager.default.moveItem(at: source, to: audio)
        #if os(iOS)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: audio.path(percentEncoded: false))
        #endif
        try write(Recording(id: id, created: created, fromWatch: true), to: directory.appending(path: "\(id).json"))
    }

    private nonisolated static func write(_ item: Recording, to file: URL) throws {
        var options: Data.WritingOptions = .atomic
        #if os(iOS)
        if item.fromWatch == true { options.insert(.completeFileProtectionUntilFirstUserAuthentication) }
        #endif
        try JSONEncoder().encode(item).write(to: file, options: options)
    }

    private static func stored(in directory: URL) -> [Recording] {
        ((try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? [])
            .filter { $0.pathExtension == "json" }
            .compactMap { try? JSONDecoder().decode(Recording.self, from: Data(contentsOf: $0)) }
            .sorted { $0.created < $1.created }
    }

    public func isRecording(block: String?) -> Bool { recording.map { $0.blockID == block } ?? false }

    /// Ein Tipp beginnt, der nächste beendet und schreibt mit.
    public func toggle(draftID: String? = nil, blockID: String? = nil) async {
        if recording != nil { await finish() } else { await start(draftID: draftID, blockID: blockID) }
    }

    /// Aufnahmen verlassen das Gerät nicht, auch nicht im Backup, und sind bei gesperrtem Gerät
    /// verschlüsselt. Eine laufende Aufnahme darf weiterschreiben.
    private nonisolated static func prepare(_ directory: URL) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        #if canImport(Darwin)
        var folder = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        #endif
        #if os(iOS)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUnlessOpen], ofItemAtPath: directory.path(percentEncoded: false))
        #endif
    }

    private func start(draftID: String?, blockID: String?) async {
        guard !starting else { return }
        starting = true
        defer { starting = false }
        error = nil
        let next = Recording(id: UUID().uuidString, created: now(), draftID: draftID, blockID: blockID)
        do {
            try Self.prepare(directory)
            // Die Beschreibung zuerst: Stürzt die App ab, findet der nächste Start die Aufnahme.
            try Self.write(next, to: info(next))
            try await engine.start(recordingTo: file(next))
            recording = next
        } catch {
            remove(next)
            self.error = error.localizedDescription
        }
    }

    /// Beendet die Aufnahme, auch wenn das System sie unterbricht (Anruf, App im Hintergrund).
    public func finish() async {
        guard let done = recording else { return }
        engine.stop()
        recording = nil
        pending = Self.stored(in: directory)
        // Entsteht gerade ein anderer Text, kommt diese Aufnahme danach dran.
        if transcribing == nil { await transcribe(done) } else { await resume() }
    }

    /// Liegengebliebenes noch einmal versuchen (Start der App, Vordergrund, Netz zurück).
    /// Kommt währenddessen etwas dazu, läuft es noch einmal.
    public func resume() async {
        resumeAgain = true
        guard !resuming else { return }
        resuming = true
        defer { resuming = false }
        while resumeAgain {
            resumeAgain = false
            // Neu lesen: Bei gesperrtem Gerät fehlte ein Teil.
            pending = Self.stored(in: directory)
            for item in pending where item.isSilent != true {
                while transcribing != nil { try? await Task.sleep(for: .milliseconds(50)) }
                if item.id != recording?.id { await transcribe(item) }
            }
        }
    }

    public func retry(_ item: Recording) async { await transcribe(item) }

    private func transcribe(_ item: Recording) async {
        // Inzwischen erledigt oder gelöscht: nicht noch einmal.
        guard transcribing == nil, pending.contains(where: { $0.id == item.id }) else { return }
        transcribing = item.id
        defer { transcribing = nil }
        do {
            let text = try await engine.transcribe(file(item)).trimmingCharacters(in: .whitespacesAndNewlines)
            if text.isEmpty {
                fail(item, "Nichts verstanden.", silent: true)
            } else if deliver?(item, text) == true {
                remove(item)
                onResult?(item, text)
            } else {
                fail(item, "Der Text ließ sich nicht speichern.")
            }
        } catch {
            fail(item, error.localizedDescription)
        }
    }

    private func fail(_ item: Recording, _ message: String, silent: Bool = false) {
        var next = item
        next.isSilent = silent
        next.error = message
        try? Self.write(next, to: info(next))
        pending = Self.stored(in: directory)
        onResult?(next, nil)
    }

    /// Löscht eine Aufnahme endgültig (auf Wunsch oder weil ihr Text abgelegt ist).
    public func remove(_ item: Recording) {
        try? FileManager.default.removeItem(at: file(item))
        try? FileManager.default.removeItem(at: info(item))
        pending = Self.stored(in: directory)
    }
}
