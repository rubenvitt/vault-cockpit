import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// Antworten der App-API, Felder wie im README („iOS-App: Login und App-API“).

/// `GET /api/app/ich`
public struct Me: Codable, Equatable, Sendable {
    public let name: String
    public let scopes: [String]
    public let version: String
}

/// `POST /lesestapel/speichern`
public struct SavedDocument: Codable, Equatable, Sendable {
    public let id: String
    public let title: String?
    public let url: String
    public let kind: String
    public let duplicate: Bool
    /// Fertiger Satz für eine Mitteilung, z. B. „Im Lesestapel: …“.
    public let message: String
}

/// `POST /api/app/einloesen`: nur der Geräte-Token, ein Sitzungs-Cookie gibt es nicht mehr.
public struct Redemption: Decodable, Sendable {
    public let token: DeviceToken
}

public struct DeviceToken: Decodable, Equatable, Sendable {
    public let token: String
    public let id: String
    public let name: String
    public let scopes: [String]
}
