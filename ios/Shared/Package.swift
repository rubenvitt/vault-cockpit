// swift-tools-version:5.9
// Gemeinsamer Code für App und Extensions: Konfiguration, Keychain, API-Client.
import PackageDescription

let package = Package(
    name: "Shared",
    // macOS nur für `swift test` auf dem Mac (Observation braucht macOS 14).
    platforms: [.iOS(.v17), .macOS(.v14), .watchOS(.v10)],
    products: [
        .library(name: "CockpitShared", targets: ["CockpitShared"]),
        // Was Uhr und iPhone teilen; die Uhr bekommt nur das.
        .library(name: "WatchLink", targets: ["WatchLink"]),
    ],
    targets: [
        .target(name: "CockpitShared"),
        .target(name: "WatchLink"),
        // Logik ohne Oberfläche; läuft auch unter Linux (`swift test`).
        // Fixtures: echte Antworten des Servers (src/cockpit, src/web/http.js) mit Test-Attrappen.
        .testTarget(name: "CockpitSharedTests", dependencies: ["CockpitShared"], resources: [.copy("Fixtures")]),
        .testTarget(name: "WatchLinkTests", dependencies: ["WatchLink"]),
    ]
)
