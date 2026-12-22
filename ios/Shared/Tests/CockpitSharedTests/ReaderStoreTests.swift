import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import CockpitShared

/// Leseansicht: Fortschritt, Entscheidungen und der Puffer ohne Netz.
final class ReaderStoreTests: XCTestCase {
    private let docID = "1031d266-e30f-4163-af2c-483c2fe68816"
    private let offline: FakeTransport.Handler = { _ in throw URLError(.notConnectedToInternet) }

    private func server(_ routes: [String: String] = [:]) -> FakeTransport {
        FakeTransport { request in
            let p = path(of: request)
            if let name = routes[p] { return (200, try fixture(name)) }
            switch p {
            case "/api/lesen/doc": return (200, try fixture("lesen-doc"))
            case "/aktion/lesen/doc/fortschritt": return (200, try fixture("lesen-aktion-fortschritt"))
            default: return (200, json(#"{"ok":true,"message":"Gespeichert","undo":{"action":"/aktion/lesen/doc/status","fields":{"id":"x","status":"stapel"}}}"#))
            }
        }
    }

    @MainActor
    private func make(_ transport: FakeTransport, saveDelay: TimeInterval = 0.02) throws -> (ReaderStore, ReadingBuffer, CockpitContext) {
        let context = makeContext(transport, directory: try temporaryDirectory())
        let buffer = ReadingBuffer(context: context, retryInterval: 3600)
        return (ReaderStore(context: context, docID: docID, buffer: buffer, saveDelay: saveDelay), buffer, context)
    }

    private func requests(_ transport: FakeTransport, _ p: String) -> [URLRequest] {
        transport.requests.filter { path(of: $0) == p }
    }

    // MARK: Laden

    @MainActor
    func testLoadSetsProgress() async throws {
        let transport = server()
        let (store, _, context) = try make(transport)
        await store.load()
        XCTAssertEqual(queryValue(transport.requests[0], "id"), docID)
        XCTAssertEqual(store.progress, 0.35)
        XCTAssertEqual(store.restLabel, "noch 8 min")
        XCTAssertNotNil(context.snapshots.load("lesen/doc/\(docID)"))
        XCTAssertFalse(store.isNotFound)
    }

    @MainActor
    func testNotFound() async throws {
        let transport = FakeTransport { _ in (404, try fixture("lesen-doc-fehlt")) }
        let (store, _, _) = try make(transport)
        await store.load()
        XCTAssertNil(store.model)
        XCTAssertTrue(store.isNotFound)
        XCTAssertEqual(store.state.error?.message, "Diesen Artikel gibt es nicht (mehr).")
    }

    // MARK: Fortschritt

    @MainActor
    func testProgressIsDebouncedAndNeverDecreases() async throws {
        let transport = server()
        let (store, _, _) = try make(transport, saveDelay: 0.05)
        await store.load()
        store.scrolled(progress: 0.5, firstVisibleBlock: 4)
        store.scrolled(progress: 0.6, firstVisibleBlock: 5)
        XCTAssertEqual(store.progress, 0.6)
        XCTAssertEqual(store.restLabel, "noch 5 min")
        XCTAssertTrue(requests(transport, "/aktion/lesen/doc/fortschritt").isEmpty)
        await waitUntil { self.requests(transport, "/aktion/lesen/doc/fortschritt").count == 1 }
        XCTAssertEqual(formFields(requests(transport, "/aktion/lesen/doc/fortschritt")[0]), ["id": docID, "fortschritt": "0.600", "anker": "199"])

        // Zurückblättern: Fortschritt bleibt, die Stelle wandert.
        store.scrolled(progress: 0.2, firstVisibleBlock: 1)
        XCTAssertEqual(store.progress, 0.6)
        await store.flushProgress()
        XCTAssertEqual(formFields(requests(transport, "/aktion/lesen/doc/fortschritt")[1]), ["id": docID, "fortschritt": "0.600", "anker": "24"])
        XCTAssertEqual(store.model?.doc.scrollAnchor, 24)
        // Nichts Neues: nichts zu senden.
        await store.flushProgress()
        try await Task.sleep(nanoseconds: 80_000_000)
        XCTAssertEqual(requests(transport, "/aktion/lesen/doc/fortschritt").count, 2)

        store.scrolled(progress: 1.4, anchor: 409)
        XCTAssertEqual(store.restLabel, "gelesen")
        await store.stop()
        XCTAssertEqual(formFields(requests(transport, "/aktion/lesen/doc/fortschritt")[2])["fortschritt"], "1.000")
    }

    @MainActor
    func testProgressWithoutNetworkKeepsOnlyTheLatest() async throws {
        let transport = server()
        let (store, buffer, context) = try make(transport)
        await store.load()
        transport.respond(offline)
        let toasts = context.toasts.toasts.count
        store.scrolled(progress: 0.5, anchor: 199)
        await store.flushProgress()
        store.scrolled(progress: 0.7, anchor: 287)
        await store.flushProgress()
        XCTAssertEqual(buffer.entries.count, 1)
        XCTAssertEqual(buffer.entries[0].id, "/aktion/lesen/doc/fortschritt:\(docID)")
        XCTAssertEqual(buffer.entries[0].fields, ["id": docID, "fortschritt": "0.700", "anker": "287"])
        XCTAssertTrue(buffer.entries[0].quiet)
        // Still: keine Meldung.
        XCTAssertEqual(context.toasts.toasts.count, toasts)

        // Gerät meldet „offline“: gleich in den Puffer, ohne Versuch.
        buffer.setOnline(false)
        let count = transport.requests.count
        store.scrolled(progress: 0.8, anchor: 334)
        await store.flushProgress()
        XCTAssertEqual(transport.requests.count, count)
        XCTAssertEqual(buffer.entries[0].fields["fortschritt"], "0.800")

        // Zurück online: der Puffer geht raus, ohne „Nachgesendet“ für den stillen Eintrag.
        transport.respond { request in
            path(of: request) == "/api/lesen/doc" ? (200, try fixture("lesen-doc")) : (200, try fixture("lesen-aktion-fortschritt"))
        }
        buffer.setOnline(true)
        await waitUntil { buffer.entries.isEmpty }
        XCTAssertEqual(formFields(requests(transport, "/aktion/lesen/doc/fortschritt").last!)["fortschritt"], "0.800")
        XCTAssertFalse(context.toasts.toasts.contains { $0.message.hasPrefix("Nachgesendet") })
    }

    func testDecimal() {
        XCTAssertEqual(ReaderStore.decimal(0.42), "0.420")
        XCTAssertEqual(ReaderStore.decimal(0.0004), "0.000")
        XCTAssertEqual(ReaderStore.decimal(0.0456), "0.046")
        XCTAssertEqual(ReaderStore.decimal(1), "1.000")
        XCTAssertEqual(ReaderStore.decimal(2), "1.000")
    }

    // MARK: Entscheidungen

    @MainActor
    func testFinishIsOptimisticAndUndoable() async throws {
        let transport = server()
        let (store, _, context) = try make(transport)
        await store.load()
        transport.hold = true
        let finishing = Task { await store.finish() }
        await waitUntil { transport.heldCount == 1 }
        XCTAssertEqual(store.model?.doc.status, .gone)
        XCTAssertEqual(store.model?.decisions, ReaderDecisions(fertig: false, vault: true, zurueck: true))
        XCTAssertTrue(store.busy.contains("fertig"))
        transport.respond { request in
            path(of: request) == "/api/lesen/doc" ? (200, try fixture("lesen-doc")) : (200, json(#"{"ok":true,"message":"Fertig, weg: Warum der Stapel wächst","doc":{"id":"1031d266-e30f-4163-af2c-483c2fe68816","status":"weg"},"undo":{"action":"/aktion/lesen/doc/status","fields":{"id":"1031d266-e30f-4163-af2c-483c2fe68816","status":"stapel"}}}"#))
        }
        transport.hold = false
        transport.release()
        let ok = await finishing.value
        XCTAssertTrue(ok)
        XCTAssertEqual(formFields(requests(transport, "/aktion/lesen/doc/fertig")[0]), ["id": docID])
        let toast = try XCTUnwrap(context.toasts.toasts.last)
        XCTAssertEqual(toast.message, "Fertig, weg: Warum der Stapel wächst")
        context.toasts.perform(toast.id)
        await waitUntil { !self.requests(transport, "/aktion/lesen/doc/status").isEmpty }
        XCTAssertEqual(formFields(requests(transport, "/aktion/lesen/doc/status")[0]), ["id": docID, "status": "stapel"])
    }

    @MainActor
    func testDecisionsWithoutNetworkAndRejected() async throws {
        let transport = server()
        let (store, buffer, context) = try make(transport)
        await store.load()

        transport.respond(offline)
        let drafted = await store.draftIngest()
        XCTAssertTrue(drafted)
        XCTAssertEqual(store.model?.doc.status, .archive)
        XCTAssertEqual(buffer.entries.map(\.id), ["/aktion/lesen/doc/vault:\(docID)"])
        XCTAssertEqual(buffer.entries[0].fields, ["id": docID, "volltext": "1", "wiki": "1"])
        XCTAssertEqual(context.toasts.toasts.last?.message, "Ingest wartet auf Netz und geht automatisch raus.")

        transport.respond { _ in (409, json(#"{"error":"action_failed","message":"Nicht in den Vault geschrieben"}"#)) }
        let back = await store.setStatus(.stack)
        XCTAssertFalse(back)
        XCTAssertEqual(store.model?.doc.status, .archive)
        XCTAssertEqual(context.toasts.toasts.last?.message, "Nicht in den Vault geschrieben")

        // Abgelehnt beim Nachsenden: bleibt mit Fehler im Puffer.
        await buffer.flush()
        XCTAssertEqual(buffer.entries.first?.error, "Nicht in den Vault geschrieben")
        XCTAssertEqual(buffer.failedCount, 1)
        XCTAssertEqual(buffer.summary, "1 nicht gesendet")
        XCTAssertEqual(context.toasts.toasts.last?.message, "Ein Eintrag ließ sich nicht nachsenden. Er bleibt im Puffer, siehe Liste.")
        let sends = requests(transport, "/aktion/lesen/doc/vault").count
        await buffer.flush()
        XCTAssertEqual(requests(transport, "/aktion/lesen/doc/vault").count, sends)
        transport.respond { _ in (200, json(#"{"ok":true,"message":"Mit Volltext im Vault: Warum der Stapel wächst"}"#)) }
        await buffer.flush(retry: true)
        XCTAssertTrue(buffer.entries.isEmpty)
        XCTAssertEqual(context.toasts.toasts.last?.message, "Nachgesendet: Mit Volltext im Vault: Warum der Stapel wächst")
    }

    // MARK: Puffer

    func testOutboxSettlesOnlyTheSentVersion() throws {
        let outbox = ReadingOutbox(file: try temporaryDirectory().appending(path: "lesen.json"))
        let first = ReadingOutbox.Entry(id: "k", action: ReadingAction.progress, fields: ["fortschritt": "0.1"], label: "Lesefortschritt: A", quiet: true, docID: "a", created: Date(timeIntervalSince1970: 1))
        try outbox.put(first)
        var newer = first
        newer.fields["fortschritt"] = "0.2"
        newer.rev = "neu"
        try outbox.put(newer)
        // Die gesendete alte Fassung räumt die neuere nicht weg.
        outbox.settle(first)
        XCTAssertEqual(outbox.all().map(\.fields), [["fortschritt": "0.2"]])
        outbox.settle(newer)
        XCTAssertTrue(outbox.all().isEmpty)
    }

    @MainActor
    func testBufferKeysAndSummary() async throws {
        let transport = FakeTransport(offline)
        let context = makeContext(transport, directory: try temporaryDirectory())
        let buffer = ReadingBuffer(context: context, retryInterval: 3600)
        XCTAssertTrue(buffer.queue(ReadingAction.vault, fields: ["id": "d", "volltext": "1"], docID: "d", title: "Doc"))
        XCTAssertTrue(buffer.queue(ReadingAction.status, fields: ["id": "d", "status": "weg"], docID: "d", title: "Doc"))
        XCTAssertTrue(buffer.queue(ReadingAction.status, fields: ["id": "d", "status": "stapel"], docID: "d", title: "Doc"))
        XCTAssertEqual(buffer.entries.map(\.id), ["/aktion/lesen/doc/vault:d", "/aktion/lesen/doc/status:d"])
        XCTAssertEqual(buffer.entries.last?.fields["status"], "stapel")
        XCTAssertEqual(buffer.summary, "2 Einträge warten auf Netz")
        // Ohne Netz: nichts geht raus, nichts geht verloren.
        await buffer.flush()
        XCTAssertEqual(buffer.entries.count, 2)
        // Übersteht einen Neustart.
        let reloaded = ReadingBuffer(context: context, retryInterval: 3600)
        XCTAssertEqual(reloaded.entries.map(\.id), buffer.entries.map(\.id))
        reloaded.discard(reloaded.entries[0])
        XCTAssertEqual(reloaded.entries.count, 1)
    }

    /// Datei einer Version mit Markierungen: Der Statuswechsel geht raus, die Markierungen gehen
    /// weder raus noch verloren und zählen nirgends mit.
    @MainActor
    func testOldQueueSendsStatusAndKeepsHighlightsInTheFile() async throws {
        let file = try temporaryDirectory().appending(path: "lesen.json")
        try json(#"""
        [{"id":"c1","action":"/aktion/lesen/markierung/neu","fields":{"id":"d","cid":"c1","quote":"Ein Satz","notiz":"Merken"},"label":"Markierung: Doc","quiet":false,"docID":"d","created":1,"rev":"r1"},
         {"id":"/aktion/lesen/markierung/notiz:h1","action":"/aktion/lesen/markierung/notiz","fields":{"id":"h1","notiz":"Neu"},"label":"Notiz: Doc","quiet":false,"docID":"d","created":2,"rev":"r2"},
         {"id":"/aktion/lesen/doc/status:d","action":"/aktion/lesen/doc/status","fields":{"id":"d","status":"weg"},"label":"Status: Doc","quiet":false,"docID":"d","created":3,"rev":"r3"},
         {"id":"c2","action":"/aktion/lesen/markierung/neu","fields":{"id":"d","cid":"c2","quote":"Zu lang"},"label":"Markierung: Doc","quiet":false,"docID":"d","created":4,"rev":"r4","error":"Die Auswahl ist zu lang","failedAt":5}]
        """#).write(to: file)
        func highlights() throws -> [String] {
            let all = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [[String: Any]])
            return all.compactMap { $0["id"] as? String }
        }
        let kept = ["c1", "/aktion/lesen/markierung/notiz:h1", "c2"]
        let transport = server()
        let context = makeContext(transport, directory: try temporaryDirectory())
        let buffer = ReadingBuffer(context: context, outbox: ReadingOutbox(file: file), retryInterval: 3600)
        XCTAssertEqual(buffer.summary, "1 Eintrag wartet auf Netz")

        await buffer.flush(retry: true)
        XCTAssertEqual(transport.requests.map { path(of: $0) }, ["/aktion/lesen/doc/status"])
        XCTAssertTrue(buffer.entries.isEmpty)
        XCTAssertEqual(buffer.summary, "")
        XCTAssertEqual(try highlights(), kept)

        // Auch Ablegen, Ablehnen und Verwerfen schreiben sie wieder mit.
        XCTAssertTrue(buffer.queue(ReadingAction.finish, fields: ["id": "d"], docID: "d", title: "Doc"))
        transport.respond { _ in (409, json(#"{"error":"action_failed","message":"Geht nicht"}"#)) }
        await buffer.flush()
        buffer.discard(try XCTUnwrap(buffer.entries.first))
        XCTAssertEqual(try highlights(), kept)
    }

    /// Vor „nur per Ingest“ gepuffert: geht unverändert raus, auch ohne `wiki`.
    @MainActor
    func testOldVaultEntriesAreStillSentUnchanged() async throws {
        let file = try temporaryDirectory().appending(path: "lesen.json")
        try json(#"""
        [{"id":"/aktion/lesen/ablegen:a","action":"/aktion/lesen/ablegen","fields":{"id":"a"},"label":"Eintrag: A","quiet":false,"docID":"a","created":1,"rev":"r1"},
         {"id":"/aktion/lesen/doc/vault:b","action":"/aktion/lesen/doc/vault","fields":{"id":"b","volltext":"1","wiki":"1"},"label":"In den Vault: B","quiet":false,"docID":"b","created":2,"rev":"r2"},
         {"id":"/aktion/lesen/doc/vault:c","action":"/aktion/lesen/doc/vault","fields":{"id":"c","volltext":"1"},"label":"In den Vault: C","quiet":false,"docID":"c","created":3,"rev":"r3"}]
        """#).write(to: file)
        let transport = FakeTransport(offline)
        let buffer = ReadingBuffer(context: makeContext(transport, directory: try temporaryDirectory()), outbox: ReadingOutbox(file: file), retryInterval: 3600)
        await buffer.flush()
        XCTAssertEqual(buffer.waitingCount, 3, "ohne Netz bleibt alles liegen")

        transport.respond { _ in (200, json(#"{"ok":true,"message":"Ingest wird entworfen"}"#)) }
        let before = transport.requests.count
        await buffer.flush()
        let sent = transport.requests.dropFirst(before)
        XCTAssertEqual(sent.map { path(of: $0) }, ["/aktion/lesen/ablegen", "/aktion/lesen/doc/vault", "/aktion/lesen/doc/vault"])
        XCTAssertEqual(sent.map(formFields), [["id": "a"], ["id": "b", "volltext": "1", "wiki": "1"], ["id": "c", "volltext": "1"]])
        XCTAssertTrue(buffer.entries.isEmpty)
    }

    /// Lesefortschritt, den der frühere Player liegen ließ, geht über den Puffer raus.
    @MainActor
    func testAdoptsProgressOfTheFormerPlayer() async throws {
        let name = "test-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        defaults.set(json(#"{"progress":[{"id":"a","progress":0.42,"anchor":120},{"id":"b","progress":1,"anchor":7}],"highlights":[{"id":"a","quote":"Ein Satz","cid":"c1"}]}"#), forKey: "player.pending")
        let context = makeContext(FakeTransport(offline), directory: try temporaryDirectory())
        let buffer = ReadingBuffer(context: context, retryInterval: 3600)
        XCTAssertTrue(buffer.queue(ReadingAction.progress, fields: ["id": "b", "fortschritt": "0.500", "anker": "3"], docID: "b", title: "B", quiet: true))

        buffer.adoptPlayerProgress(from: defaults)
        let fields = Dictionary(uniqueKeysWithValues: buffer.entries.map { ($0.docID, $0.fields) })
        XCTAssertEqual(fields["a"], ["id": "a", "fortschritt": "0.420", "anker": "120"])
        XCTAssertEqual(fields["b"]?["fortschritt"], "0.500", "was schon wartet, ist neuer")
        let rest = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(defaults.data(forKey: "player.pending"))) as? [String: [[String: Any]]])
        XCTAssertEqual(rest["progress"]?.count, 0)
        XCTAssertEqual(rest["highlights"]?.first?["cid"] as? String, "c1", "Markierungen bleiben liegen")

        // Ein zweiter Start übernimmt nichts noch einmal.
        buffer.entries.forEach(buffer.discard)
        buffer.adoptPlayerProgress(from: defaults)
        XCTAssertTrue(buffer.entries.isEmpty)
    }
}
