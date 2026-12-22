import Foundation

/// Entwürfe der Bögen auf dem Gerät: eine Datei je Bogen und Fassung, samt dem Bogen selbst. So
/// lässt sich ein abgebrochener Bogen ohne Netz weiter ausfüllen, und Abgeschicktes wartet hier,
/// bis der Server es bestätigt hat. Übersteht Neustart und Abmelden; ist kein Zwischenspeicher.
public struct SheetDrafts: Sendable {
    public struct Draft: Codable, Equatable, Identifiable, Sendable {
        public let sheet: DaySheet
        public var answers: [String: SheetAnswer]
        /// Bleibt über alle Versuche gleich, damit dieselbe Sendung nur einmal zählt.
        public let sendID: String
        /// Abgeschickt, aber noch nicht bestätigt.
        public var isSubmitted = false
        /// Der Server hat die Sendung abgelehnt; die Antworten bleiben hier stehen.
        public var error: String?
        public var updatedAt: Date
        /// Aufnahmen, deren Text schon in den Antworten steht; keine wird zweimal angehängt.
        public var spoken: Set<String>?

        public var id: String { "\(sheet.id)-\(sheet.revision)" }
        public var confirmedCount: Int { answers.values.filter(\.confirmed).count }

        public init(sheet: DaySheet, answers: [String: SheetAnswer] = [:], sendID: String = UUID().uuidString, updatedAt: Date) {
            self.sheet = sheet
            self.answers = answers
            self.sendID = sendID
            self.updatedAt = updatedAt
        }
    }

    public let directory: URL

    public init(directory: URL) {
        self.directory = directory
    }

    /// `Application Support/Boegen`, mit im Gerätebackup.
    public static func applicationSupport() -> SheetDrafts {
        let base = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        return SheetDrafts(directory: base.appending(path: "Boegen", directoryHint: .isDirectory))
    }

    public func all() -> [Draft] {
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.pathExtension == "json" }
            .compactMap { try? JSONDecoder().decode(Draft.self, from: Data(contentsOf: $0)) }
            .sorted { $0.id < $1.id }
    }

    public func load(_ sheet: DaySheet) -> Draft? {
        all().first { $0.sheet.id == sheet.id && $0.sheet.revision == sheet.revision }
    }

    public func save(_ draft: Draft) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try JSONEncoder().encode(draft).write(to: file(draft), options: .atomic)
    }

    public func remove(_ draft: Draft) {
        try? FileManager.default.removeItem(at: file(draft))
    }

    /// Die ID kommt vom Server; im Dateinamen bleiben nur Ziffern, Buchstaben und `-`.
    private func file(_ draft: Draft) -> URL {
        directory.appending(path: "\(String(draft.id.filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") })).json")
    }
}
