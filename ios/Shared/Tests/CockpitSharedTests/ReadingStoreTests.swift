import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import CockpitShared

/// Eingang und Stapel gegen die Fixtures des Servers.
final class ReadingStoreTests: XCTestCase {
    /// Lesewege antworten mit ihrer Fixture, Aktionen ohne eigene Antwort mit `{ok, message}`.
    private func server(_ routes: [String: String] = [:]) -> FakeTransport {
        FakeTransport { request in
            let p = path(of: request)
            if let name = routes[p] { return (200, try fixture(name)) }
            switch p {
            case "/api/lesen/eingang": return (200, try fixture("lesen-eingang"))
            case "/api/lesen/stapel": return (200, try fixture("lesen-stapel"))
            default: return (200, json(#"{"ok":true,"message":"Gespeichert"}"#))
            }
        }
    }

    private let failure = json(#"{"error":"action_failed","message":"Liegt nicht mehr im Eingang: Neu im Blog"}"#)

    @MainActor
    private func context(_ transport: FakeTransport) throws -> CockpitContext {
        makeContext(transport, directory: try temporaryDirectory())
    }

    // MARK: Eingang

    @MainActor
    func testInboxDecisionMovesOnBeforeTheServerAnswers() async throws {
        let transport = server(["/aktion/lesen/sortieren": "lesen-aktion-sortieren"])
        let context = try context(transport)
        let store = InboxStore(context: context)
        await store.load()
        let card = try XCTUnwrap(store.card)

        transport.hold = true
        let deciding = Task { await store.decide(.weg) }
        await waitUntil { transport.heldCount == 1 }
        XCTAssertNil(store.card)
        XCTAssertTrue(store.isDeciding)
        XCTAssertEqual(store.model?.left, 0)
        XCTAssertEqual(store.model?.today.seen, 2)
        XCTAssertEqual(store.model?.today.last?.id, card.id)
        XCTAssertEqual(store.model?.undo?.fields, ["id": card.id, "ziel": "eingang"])

        transport.respond { request in
            path(of: request) == "/api/lesen/eingang" ? (200, try fixture("lesen-eingang-leer")) : (200, try fixture("lesen-aktion-sortieren"))
        }
        transport.hold = false
        transport.release()
        let ok = await deciding.value
        XCTAssertTrue(ok)
        XCTAssertFalse(store.isDeciding)
        let action = transport.requests[1]
        XCTAssertEqual(path(of: action), "/aktion/lesen/sortieren")
        XCTAssertEqual(formFields(action), ["id": card.id, "ziel": "weg"])
        XCTAssertEqual(action.value(forHTTPHeaderField: "Authorization"), "Bearer vct_geheim")
        XCTAssertEqual(path(of: transport.requests[2]), "/api/lesen/eingang")
        // Weg, Stapel und Lesen melden nichts: Die Karte fliegt, „Rückgängig“ steht in der Leiste.
        XCTAssertTrue(context.toasts.toasts.isEmpty)
        XCTAssertEqual(context.toasts.haptic?.intent, .selection)
    }

    @MainActor
    func testInboxShowsTheNextCardAtOnceAndSendsInOrder() async throws {
        let transport = server(["/api/lesen/eingang": "lesen-eingang-vorrat", "/aktion/lesen/sortieren": "lesen-aktion-sortieren"])
        let context = try context(transport)
        let store = InboxStore(context: context)
        await store.load()
        XCTAssertEqual(store.card?.displayTitle, "Erste Karte")
        XCTAssertEqual(store.upcoming.map(\.displayTitle), ["Zweite Karte", "Dritte Karte"])
        XCTAssertEqual(store.model?.vault, true)

        transport.hold = true
        let first = Task { await store.decide(.stapel) }
        await waitUntil { transport.heldCount == 1 }
        // Die zweite Karte liegt sofort oben, ohne auf den Server zu warten.
        XCTAssertEqual(store.card?.displayTitle, "Zweite Karte")
        XCTAssertEqual(store.upcoming.map(\.displayTitle), ["Dritte Karte"])
        XCTAssertFalse(store.isLoadingNext)
        XCTAssertEqual(store.model?.left, 4)
        XCTAssertEqual(store.model?.today.seen, 2)
        // Aus einem Feed „nur lesen“: kein Ablegen für diese Karte.
        XCTAssertEqual(store.model?.vault, false)
        let filed = await store.file()
        XCTAssertFalse(filed)

        let second = Task { await store.decide(.weg) }
        await waitUntil { store.pendingCount == 2 }
        XCTAssertEqual(store.card?.displayTitle, "Dritte Karte")
        XCTAssertEqual(store.model?.vault, true)
        XCTAssertEqual(store.model?.undo?.fields["id"], "00000002-0000-4000-8000-000000000002")
        // Erst die erste Entscheidung, die zweite wartet.
        XCTAssertEqual(transport.requests.count, 2)

        transport.hold = false
        transport.release()
        let results = await [first.value, second.value]
        XCTAssertEqual(results, [true, true])
        XCTAssertFalse(store.isDeciding)
        XCTAssertEqual(formFields(transport.requests[1]), ["id": "00000001-0000-4000-8000-000000000001", "ziel": "stapel"])
        XCTAssertEqual(formFields(transport.requests[2]), ["id": "00000002-0000-4000-8000-000000000002", "ziel": "weg"])
        // Neu geladen wird einmal, wenn alles angekommen ist.
        XCTAssertEqual(transport.requests.dropFirst(3).map { path(of: $0) }, ["/api/lesen/eingang"])
    }

    @MainActor
    func testInboxRejectedDecisionBringsBackEverythingUnsentInOrder() async throws {
        let transport = server(["/api/lesen/eingang": "lesen-eingang-vorrat"])
        let context = try context(transport)
        let store = InboxStore(context: context)
        await store.load()
        let before = store.model

        transport.hold = true
        let first = Task { await store.decide(.stapel) }
        await waitUntil { transport.heldCount == 1 }
        let second = Task { await store.decide(.weg) }
        await waitUntil { store.pendingCount == 2 }
        transport.respond { _ in throw URLError(.notConnectedToInternet) }
        transport.hold = false
        transport.release()
        let results = await [first.value, second.value]
        XCTAssertEqual(results, [false, false])
        XCTAssertEqual(store.model, before)
        XCTAssertEqual(store.card?.displayTitle, "Erste Karte")
        XCTAssertEqual(store.upcoming.map(\.displayTitle), ["Zweite Karte", "Dritte Karte"])
        XCTAssertFalse(store.isDeciding)
        // Die zweite Entscheidung ging gar nicht erst hinaus.
        XCTAssertEqual(transport.requests.count, 2)
        XCTAssertEqual(context.toasts.toasts.last?.kind, .error)
    }

    @MainActor
    func testInboxReloadKeepsDecisionsThatAreStillOnTheirWay() async throws {
        let transport = server(["/api/lesen/eingang": "lesen-eingang-vorrat", "/aktion/lesen/sortieren": "lesen-aktion-sortieren"])
        let context = try context(transport)
        let store = InboxStore(context: context)
        await store.load()

        transport.hold = true
        let deciding = Task { await store.decide(.weg) }
        await waitUntil { transport.heldCount == 1 }
        // Der Server kennt die Entscheidung noch nicht und schickt die erste Karte wieder mit.
        let reloading = Task { await store.refresh() }
        await waitUntil { transport.heldCount == 2 }
        transport.releaseOldest()
        transport.releaseOldest()
        // Hier nur das Neuladen abwarten; die Entscheidung läuft weiter.
        await reloading.value
        if store.isDeciding {
            XCTAssertEqual(store.card?.displayTitle, "Zweite Karte")
            XCTAssertEqual(store.model?.left, 4)
        }
        transport.hold = false
        transport.release()
        let ok = await deciding.value
        XCTAssertTrue(ok)
    }

    @MainActor
    func testInboxDecisionComesBackWhenRejected() async throws {
        let transport = server()
        let context = try context(transport)
        let store = InboxStore(context: context)
        await store.load()
        let before = store.model
        transport.respond { [failure] request in
            path(of: request) == "/api/lesen/eingang" ? (200, try fixture("lesen-eingang")) : (409, failure)
        }
        let ok = await store.decide(.stapel)
        XCTAssertFalse(ok)
        XCTAssertEqual(store.model, before)
        XCTAssertEqual(context.toasts.toasts.last?.message, "Liegt nicht mehr im Eingang: Neu im Blog")
        XCTAssertEqual(context.toasts.toasts.last?.kind, .error)
        // Keine Karte geladen, solange die alte zurück ist.
        XCTAssertEqual(transport.requests.count, 2)
    }

    @MainActor
    func testInboxUndoLastAndFile() async throws {
        let transport = server()
        let context = try context(transport)
        let store = InboxStore(context: context)
        await store.load()
        let undone = await store.undoLast()
        XCTAssertTrue(undone)
        XCTAssertEqual(formFields(transport.requests[1]), ["id": "2f94c7c3-f257-413a-be3a-365c29ddcb50", "ziel": "eingang"])
        XCTAssertEqual(path(of: transport.requests[2]), "/api/lesen/eingang")

        let filed = await store.file()
        XCTAssertTrue(filed)
        XCTAssertEqual(path(of: transport.requests[3]), "/aktion/lesen/ablegen")
        XCTAssertEqual(formFields(transport.requests[3]), ["id": "64e6253f-0e9a-4a0b-8b7b-ea1e7ec0575d"])
    }

    @MainActor
    func testSaveAddressKeepsItsIDUntilItArrives() async throws {
        let transport = FakeTransport { _ in throw URLError(.notConnectedToInternet) }
        let context = try context(transport)
        let store = InboxStore(context: context)

        let empty = await store.save(url: "   ")
        XCTAssertNil(empty)
        XCTAssertEqual(context.toasts.toasts.last?.message, "Bitte eine Adresse eingeben")
        XCTAssertTrue(transport.requests.isEmpty)

        let cid = store.saveCID
        let offline = await store.save(url: " https://blatt.example.org/neu ")
        XCTAssertNil(offline)
        XCTAssertEqual(context.toasts.toasts.last?.message, "Keine Verbindung zu Laterne. Nichts gespeichert.")
        XCTAssertEqual(store.saveCID, cid)

        transport.respond { request in
            path(of: request) == "/api/lesen/eingang" ? (200, try fixture("lesen-eingang")) : (200, try fixture("lesen-aktion-speichern"))
        }
        let saved = await store.save(url: "https://blatt.example.org/neu")
        XCTAssertEqual(saved?.title, "Vom Speichern")
        XCTAssertEqual(formFields(transport.requests[1]), ["url": "https://blatt.example.org/neu", "cid": cid])
        XCTAssertNotEqual(store.saveCID, cid)
        XCTAssertEqual(context.toasts.toasts.last?.message, "Gespeichert: Vom Speichern")
        // Im Eingang gelandet: die Karte lädt neu.
        XCTAssertEqual(path(of: transport.requests[2]), "/api/lesen/eingang")
    }

    @MainActor
    func testUploadPDFAsMultipart() async throws {
        let transport = server(["/aktion/lesen/pdf": "lesen-aktion-speichern"])
        let context = try context(transport)
        let store = InboxStore(context: context)

        let tooBig = await store.uploadPDF(Data(count: InboxStore.maxPDFBytes + 1), filename: "gross.pdf")
        XCTAssertNil(tooBig)
        XCTAssertEqual(context.toasts.toasts.last?.message, "Die Datei ist zu groß (höchstens 20 MB).")
        XCTAssertTrue(transport.requests.isEmpty)

        let cid = store.uploadCID
        let doc = await store.uploadPDF(Data("%PDF-1.4 Inhalt".utf8), filename: "Stapel \"neu\".pdf")
        XCTAssertEqual(doc?.id, "115f92b3-95af-49e6-bca1-9a2500467316")
        let request = transport.requests[0]
        XCTAssertEqual(path(of: request), "/aktion/lesen/pdf")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Accept"), "application/json")
        let type = try XCTUnwrap(request.value(forHTTPHeaderField: "Content-Type"))
        XCTAssertTrue(type.hasPrefix("multipart/form-data; boundary="))
        let boundary = String(type.dropFirst("multipart/form-data; boundary=".count))
        let body = String(decoding: try XCTUnwrap(request.httpBody), as: UTF8.self)
        XCTAssertEqual(body, "--\(boundary)\r\nContent-Disposition: form-data; name=\"cid\"\r\n\r\n\(cid)\r\n--\(boundary)\r\nContent-Disposition: form-data; name=\"datei\"; filename=\"Stapel neu.pdf\"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 Inhalt\r\n--\(boundary)--\r\n")
        XCTAssertNotEqual(store.uploadCID, cid)
    }

    // MARK: Stapel

    @MainActor
    func testStackQueryAndFile() async throws {
        let transport = server(["/aktion/lesen/ablegen": "lesen-aktion-sortieren"])
        let context = try context(transport)
        let store = StackStore(context: context)
        await store.load(StackQuery(zeit: 15, sort: "kurz", group: "ohne"))
        XCTAssertEqual(queryValue(transport.requests[0], "zeit"), "15")
        XCTAssertEqual(queryValue(transport.requests[0], "sort"), "kurz")
        XCTAssertEqual(queryValue(transport.requests[0], "gruppe"), "ohne")
        XCTAssertNotNil(context.snapshots.load("lesen/stapel/15/kurz/ohne"))

        await store.setZeit(nil)
        XCTAssertNil(queryValue(transport.requests[1], "zeit"))
        XCTAssertEqual(store.query, StackQuery(sort: "kurz", group: "ohne"))

        let item = try XCTUnwrap(store.model?.items.first)
        transport.hold = true
        let filing = Task { await store.file(item) }
        await waitUntil { transport.heldCount == 1 }
        XCTAssertFalse(store.model?.items.contains { $0.id == item.id } ?? true)
        XCTAssertEqual(store.model?.count, 3)
        XCTAssertTrue(store.busy.contains(item.id))
        transport.hold = false
        transport.release()
        let ok = await filing.value
        XCTAssertTrue(ok)
        XCTAssertEqual(formFields(transport.requests[2]), ["id": item.id])
        XCTAssertEqual(context.toasts.toasts.last?.action?.label, "Rückgängig")
        XCTAssertEqual(path(of: transport.requests[3]), "/api/lesen/stapel")
    }

    @MainActor
    func testPrefetchDocsForOfflineReading() async throws {
        let transport = server(["/api/lesen/doc": "lesen-doc"])
        let context = try context(transport)
        let store = StackStore(context: context)
        await store.load()
        let ids = try XCTUnwrap(store.model?.items.prefix(2).map(\.id))
        let loaded = await store.prefetchDocs(limit: 2)
        XCTAssertEqual(loaded, 2)
        XCTAssertEqual(transport.requests.dropFirst().map { queryValue($0, "id") }, ids)
        for id in ids { XCTAssertNotNil(context.snapshots.load("lesen/doc/\(id)")) }
        // Frisch gespeichert: nichts neu.
        let again = await store.prefetchDocs(limit: 2)
        XCTAssertEqual(again, 0)
        XCTAssertEqual(transport.requests.count, 3)
        // Ohne Netz öffnet die Leseansicht den gespeicherten Stand.
        transport.respond { _ in throw URLError(.notConnectedToInternet) }
        let reader = ReaderStore(context: context, docID: ids[0], buffer: ReadingBuffer(context: context))
        await reader.load()
        XCTAssertNotNil(reader.model)
        XCTAssertTrue(reader.state.isStale)
        XCTAssertTrue(reader.state.isOffline)
        let offline = await store.prefetchDocs(limit: 4, maxAge: 0)
        XCTAssertEqual(offline, 0)
    }

    // MARK: Formular

    func testRepeatedFormFields() {
        XCTAssertEqual(CockpitAPI.formBody(pairs: [("doc", "b"), ("art", "C++ & mehr"), ("doc", "a")]), "doc=b&art=C%2B%2B%20%26%20mehr&doc=a")
    }
}
