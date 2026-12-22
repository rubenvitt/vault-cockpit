import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import CockpitShared

final class CaptureStoreTests: XCTestCase {
    @MainActor
    func testOfflineCaptureWaitsAndResendsWithSameCID() async throws {
        let transport = FakeTransport { _ in throw URLError(.notConnectedToInternet) }
        let directory = try temporaryDirectory()
        let context = makeContext(transport, directory: directory)
        let capture = CaptureStore(context: context, retryInterval: 3600)
        capture.text = "! Zahnarzt anrufen"
        XCTAssertEqual(capture.buttonTitle, "Aufgabe anlegen")
        let cid = capture.cid
        await capture.submit()

        // Feld frei, neue ID, Eintrag mit der alten ID im Puffer.
        XCTAssertEqual(capture.text, "")
        XCTAssertNotEqual(capture.cid, cid)
        XCTAssertEqual(capture.entries.map(\.id), [cid])
        XCTAssertEqual(capture.entries.first?.kind, "Aufgabe")
        XCTAssertEqual(capture.outboxSummary, "1 Eintrag wartet auf Netz")
        XCTAssertEqual(context.toasts.toasts.last?.message, "Aufgabe wartet auf Netz und geht automatisch raus.")
        XCTAssertEqual(context.toasts.toasts.last?.kind, .ok)

        // Der Puffer übersteht einen Neustart der App.
        XCTAssertEqual(CaptureStore(context: makeContext(transport, directory: directory)).entries.map(\.id), [cid])

        // Netz wieder da: Nachsenden mit derselben ID.
        transport.respond { _ in (200, try fixture("aktion-erfassen-aufgabe")) }
        var flushed = false
        capture.onFlushed = { flushed = true }
        await capture.flush()
        let resent = try XCTUnwrap(transport.requests.last)
        XCTAssertEqual(path(of: resent), "/aktion/erfassen")
        XCTAssertEqual(formFields(resent), ["text": "! Zahnarzt anrufen", "cid": cid])
        XCTAssertTrue(capture.entries.isEmpty)
        XCTAssertTrue(context.outbox.all().isEmpty)
        XCTAssertTrue(flushed)
        XCTAssertEqual(context.toasts.toasts.last?.message, "Nachgesendet: Aufgabe angelegt: INB-7 liegt in Gesundheit, fällig morgen")
    }

    @MainActor
    func testRejectedEntryStaysUntilRetry() async throws {
        let transport = FakeTransport { _ in (400, json(#"{"error":"action_failed","message":"Ungültige Capture-ID"}"#)) }
        let context = makeContext(transport, directory: try temporaryDirectory())
        try context.outbox.put(CaptureOutbox.Entry(id: "cid-1", text: "Notiz", created: context.now()))
        let capture = CaptureStore(context: context, retryInterval: 3600)
        await capture.flush()
        XCTAssertEqual(capture.entries.first?.error, "Ungültige Capture-ID")
        XCTAssertEqual(capture.failedCount, 1)
        XCTAssertEqual(capture.outboxSummary, "1 nicht gesendet")
        XCTAssertEqual(context.toasts.toasts.last?.message, "Ein Eintrag ließ sich nicht nachsenden. Er bleibt im Puffer, siehe Liste.")

        // Ohne `retry` bleibt der abgelehnte Eintrag liegen, mit geht er noch einmal raus.
        let sent = transport.requests.count
        await capture.flush()
        XCTAssertEqual(transport.requests.count, sent)
        transport.respond { _ in (200, json(#"{"ok":true,"message":"Notiz angelegt: inbox/x.md","result":{"kind":"note","path":"inbox/x.md","duplicate":false}}"#)) }
        await capture.flush(retry: true)
        XCTAssertEqual(formFields(transport.requests.last!)["cid"], "cid-1")
        XCTAssertTrue(capture.entries.isEmpty)

        // Zurück ins Feld und Verwerfen.
        try context.outbox.put(CaptureOutbox.Entry(id: "cid-2", text: "Zurück", created: context.now(), error: "abgelehnt"))
        try context.outbox.put(CaptureOutbox.Entry(id: "cid-3", text: "Weg", created: context.now().addingTimeInterval(1)))
        let again = CaptureStore(context: context, retryInterval: 3600)
        again.backToField(again.entries[0])
        XCTAssertEqual(again.text, "Zurück")
        again.discard(again.entries[0])
        XCTAssertTrue(again.entries.isEmpty)
    }

    @MainActor
    func testUnauthorizedParksTextAndAsksForLogin() async throws {
        let transport = FakeTransport { _ in (401, json(#"{"error":"unauthorized","message":"Die Anmeldung ist abgelaufen. Bitte neu anmelden."}"#)) }
        let context = makeContext(transport, directory: try temporaryDirectory())
        var loggedOut = false
        context.onUnauthorized = { loggedOut = true }
        let capture = CaptureStore(context: context, retryInterval: 3600)
        capture.text = "Nicht verlieren"
        await capture.submit()
        XCTAssertTrue(loggedOut)
        XCTAssertTrue(capture.loginNeeded)
        XCTAssertEqual(capture.entries.map(\.text), ["Nicht verlieren"])
    }

    @MainActor
    func testServerRejectionKeepsTextAndCID() async throws {
        let transport = FakeTransport { _ in (503, json(#"{"error":"action_failed","message":"Für Aufgaben mit ! fehlt der Zunder-Zugang (Einstellungen → Zunder)"}"#)) }
        let context = makeContext(transport, directory: try temporaryDirectory())
        let capture = CaptureStore(context: context, retryInterval: 3600)
        capture.text = "! Aufgabe"
        let cid = capture.cid
        await capture.submit()
        XCTAssertEqual(capture.text, "! Aufgabe")
        XCTAssertEqual(capture.cid, cid)
        XCTAssertTrue(capture.entries.isEmpty)
        XCTAssertEqual(context.toasts.toasts.last?.kind, .error)
    }

    @MainActor
    func testEmptySubmitOnlyNudges() async throws {
        let transport = FakeTransport()
        let capture = CaptureStore(context: makeContext(transport, directory: try temporaryDirectory()))
        capture.text = "  \n "
        await capture.submit()
        XCTAssertEqual(capture.nudge, 1)
        XCTAssertTrue(transport.requests.isEmpty)
    }

    @MainActor
    func testTaskSuccessOffersOpen() async throws {
        let transport = FakeTransport { _ in (200, try fixture("aktion-erfassen-aufgabe")) }
        let context = makeContext(transport, directory: try temporaryDirectory())
        var opened: URL?
        context.openURL = { opened = $0 }
        let capture = CaptureStore(context: context)
        capture.text = "! Zahnarzt anrufen morgen #gesundheit"
        await capture.submit()
        let toast = try XCTUnwrap(context.toasts.toasts.last)
        XCTAssertEqual(toast.action?.label, "Öffnen")
        context.toasts.perform(toast.id)
        XCTAssertEqual(opened?.absoluteString, "https://zunder.test/#/aufgabe/c2")
    }

    // MARK: Vorschau

    @MainActor
    func testPreviewIsDebouncedAndOnlyForTasksAndArticles() async throws {
        let transport = FakeTransport { _ in (200, try fixture("vorschau-aufgabe")) }
        let capture = CaptureStore(context: makeContext(transport, directory: try temporaryDirectory()), previewDelay: 0.05)
        capture.text = "!"
        capture.text = "! Zahn"
        capture.text = "! Zahnarzt anrufen morgen"
        XCTAssertTrue(transport.requests.isEmpty)
        await waitUntil { capture.preview != nil }
        try await Task.sleep(nanoseconds: 100_000_000)
        // Nur der letzte Stand nach der Pause geht zum Server.
        XCTAssertEqual(transport.requests.count, 1)
        XCTAssertEqual(queryValue(transport.requests[0], "text"), "! Zahnarzt anrufen morgen")
        XCTAssertEqual(path(of: transport.requests[0]), "/api/erfassen/vorschau")
        XCTAssertEqual(capture.preview?.summary, "Aufgabe · morgen · Gesundheit · Phönix-Schritt KW 42")

        // Notizen bekommen keine Vorschau und fragen nicht.
        capture.text = "Eine Notiz"
        XCTAssertNil(capture.preview)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(transport.requests.count, 1)
    }

    @MainActor
    func testPreviewHidesWhenOfflineAndDropsStaleAnswers() async throws {
        let transport = FakeTransport { _ in throw URLError(.notConnectedToInternet) }
        let capture = CaptureStore(context: makeContext(transport, directory: try temporaryDirectory()), previewDelay: 3600)
        capture.text = "! Aufgabe"
        await capture.refreshPreview()
        XCTAssertNil(capture.preview)

        // Eine langsame Antwort zu altem Text darf die neue Lage nicht überschreiben.
        transport.respond { _ in (200, try fixture("vorschau-aufgabe")) }
        transport.hold = true
        let slow = Task { await capture.refreshPreview() }
        await waitUntil { transport.heldCount == 1 }
        capture.text = "Notiz"
        transport.release()
        await slow.value
        XCTAssertNil(capture.preview)
    }
}
