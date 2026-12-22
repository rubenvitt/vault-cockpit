import AppIntents
import Observation

/// Öffnet die App und beginnt eine Aufnahme: vom Widget, aus dem Kontrollzentrum, vom
/// Sperrbildschirm oder über die Aktionstaste. Gehört zu App und Widget, sonst öffnet iOS die App nicht.
/// Absichtlich kein Link: Den könnte jede Webseite aufrufen und das Mikrofon einschalten.
struct SpeakIntent: AppIntent {
    static let title: LocalizedStringResource = "Sprechen"
    static let description = IntentDescription("Öffnet Laterne und nimmt auf.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        SpeakRequest.shared.isPending = true
        return .result()
    }
}

/// Merkt den Wunsch, bis die App vorn und angemeldet ist.
@MainActor
@Observable
final class SpeakRequest {
    static let shared = SpeakRequest()
    var isPending = false
}
