import Foundation

/// Eine Aufnahme der Uhr. Die `id` bleibt bis zum Server dieselbe (Erfassungs-ID), damit ein zweiter
/// Versuch nichts doppelt anlegt.
public struct SpokenMemo: Equatable, Identifiable, Sendable {
    public let id: String
    public let created: Date

    public init(id: String = UUID().uuidString, created: Date) {
        self.id = id
        self.created = created
    }

    /// Begleitdaten der Datei (`WCSession.transferFile`).
    public var metadata: [String: Any] { ["id": id, "created": created.timeIntervalSince1970] }

    /// Die `id` wird zum Dateinamen, deshalb nur eine echte UUID.
    public init?(metadata: [String: Any]?) {
        guard let id = metadata?["id"] as? String, UUID(uuidString: id) != nil, let created = metadata?["created"] as? Double else { return nil }
        self.init(id: id, created: Date(timeIntervalSince1970: created))
    }
}

/// Rückmeldung des iPhones: verstandener Text oder der Grund, warum die Aufnahme dort noch liegt.
public struct MemoReceipt: Equatable, Sendable {
    public let id: String
    public let text: String?
    public let problem: String?

    public init(id: String, text: String? = nil, problem: String? = nil) {
        self.id = id
        self.text = text
        self.problem = problem
    }

    public var userInfo: [String: Any] {
        var info = ["id": id]
        info["text"] = text
        info["problem"] = problem
        return info
    }

    public init?(userInfo: [String: Any]) {
        guard let id = userInfo["id"] as? String else { return nil }
        self.init(id: id, text: userInfo["text"] as? String, problem: userInfo["problem"] as? String)
    }
}
