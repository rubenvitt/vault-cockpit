import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import CockpitShared

/// „Fragen“: Skills, Gespräch, Bausteine und Vorschläge. Die Fixtures sind erfunden.
final class AskTests: XCTestCase {
    private let offline: FakeTransport.Handler = { _ in throw URLError(.notConnectedToInternet) }

    private func decode<T: Decodable>(_ type: T.Type, _ name: String) throws -> T {
        try CockpitAPI.decode(T.self, from: fixture(name))
    }

    private func server(_ routes: [String: String] = [:]) -> FakeTransport {
        FakeTransport { request in
            let p = path(of: request)
            if p == "/api/fragen" {
                return (200, try fixture(routes[p] ?? (queryValue(request, "id") == nil ? "fragen" : "fragen-gespraech")))
            }
            return (200, json(#"{"ok":true,"message":"Erledigt","id":"g9","turn":1}"#))
        }
    }

    private func actions(_ transport: FakeTransport) -> [URLRequest] {
        transport.requests.filter { $0.httpMethod == "POST" }
    }

    private func answer() throws -> AskAnswer {
        guard case .answer(let answer) = try decode(AskThreadReply.self, "fragen-gespraech").thread.turns[1] else { throw XCTSkip("keine Antwort") }
        return answer
    }

    // MARK: Dekodieren

    func testOverviewAndOlderServer() throws {
        let model = try decode(AskOverview.self, "fragen")
        XCTAssertEqual(model.skills.filter { $0.main == true }.map(\.name), ["wiki-query", "wiki-crystallize"])
        XCTAssertEqual(model.skills.last?.limits, "Braucht hier nicht Vorhandenes: Mail, Kalender")
        XCTAssertEqual(model.skills.filter { $0.matches("packliste") }.map(\.name), ["reiseplan"])
        XCTAssertEqual(model.threads.last?.skill?.title, "Kristallisieren")

        let old = try decode(AskOverview.self, "fragen-alt")
        XCTAssertEqual(old.skills, [])
        XCTAssertEqual(old.threads.map(\.title), ["Moos im Garten"])
    }

    func testAnswerKeepsTheIndexOfEveryBlock() throws {
        let thread = try decode(AskThreadReply.self, "fragen-gespraech").thread
        guard case .question(let question) = thread.turns[0] else { return XCTFail("Frage erwartet") }
        XCTAssertEqual(question.web, true)
        let answer = try answer()
        XCTAssertEqual(answer.blocks.count, 17)
        XCTAssertEqual(answer.blocks[1], .unknown, "unbekannte Art")
        XCTAssertEqual(answer.blocks[16], .unknown, "kaputter Baustein")
        XCTAssertEqual(answer.proposals.map(\.block), [10, 11, 12, 13, 14, 15])
        guard case .checklist(_, let items, let done) = answer.blocks[4] else { return XCTFail("Checkliste erwartet") }
        XCTAssertEqual(items.map(\.text), ["Steine sammeln", "Wasser abdecken"])
        XCTAssertEqual(done, [0])
        guard case .note(nil, let blocks) = answer.blocks[9], case .callout(let callout) = blocks[0] else { return XCTFail("Hinweis erwartet") }
        XCTAssertEqual(callout.family, .warn)
        XCTAssertEqual(NoteInline.plainText(callout.title), "Achtung")
        XCTAssertEqual(answer.resolve("Moosbeet.md"), "00-inbox/Moosbeet.md", "nur der Name")
        XCTAssertEqual(answer.resolve("wiki/Boden.md"), "wiki/Boden.md")
    }

    func testProposalPreview() throws {
        let proposals = try answer().proposals.map(\.proposal)
        XCTAssertEqual(proposals.map(\.isOpen), [true, true, true, true, false, false])
        XCTAssertEqual(proposals[1].before, "trocken")
        XCTAssertEqual(proposals[1].after, "(entfernen)")
        XCTAssertEqual(proposals[2].target, "wiki/Laubmoos.md")
        XCTAssertEqual(proposals[3].after, "status: (entfernen)\ntags: [garten, pflanzen]")
    }

    func testRunningAnswer() throws {
        let thread = try decode(AskThreadReply.self, "fragen-laeuft").thread
        guard case .answer(let answer) = thread.turns[1] else { return XCTFail("Antwort erwartet") }
        XCTAssertTrue(thread.busy && answer.isBusy)
        XCTAssertEqual(answer.step, "Liest „Kompost“")
        XCTAssertEqual(answer.progress, 3)
    }

    // MARK: Markdown

    func testMarkdownBlocks() {
        let blocks = NoteMarkdown.parse("""
        # Titel
        Erste Zeile
        zweite Zeile

        1. eins
        2. zwei
          - tief
        - [x] fertig

        > [!tip] Merke
        > Text

        > nur Zitat

        | A | B |
        |---|--:|
        | [[wiki/a\\|x]] | `1|2` |

        ```js
        # kein Titel
        ```
        ---
        """)
        guard blocks.count == 9 else { return XCTFail("\(blocks)") }
        XCTAssertEqual(blocks[1], .paragraph([.text("Erste Zeile"), .lineBreak, .text("zweite Zeile")]))
        guard case .list(let ordered) = blocks[2], case .list(let bullets) = blocks[3], case .callout(let callout) = blocks[4],
              case .table(let table) = blocks[6] else { return XCTFail("\(blocks)") }
        XCTAssertEqual(ordered.items.count, 2)
        XCTAssertEqual(bullets.items.map(\.depth), [1, 0])
        XCTAssertEqual(bullets.items[1].task, NoteCheckbox(done: true, n: nil, line: nil))
        XCTAssertEqual(NoteInline.plainText(callout.title), "Merke")
        XCTAssertEqual(callout.children, [.paragraph([.text("Text")])])
        XCTAssertEqual(blocks[5], .quote([.text("nur Zitat")]))
        XCTAssertEqual(table.align, [nil, .trailing])
        XCTAssertEqual(table.rows, [[[.wikilink(NoteWikilink(note: "wiki/a.md", text: "x"))], [.code("1|2")]]])
        XCTAssertEqual(blocks[7], .code(lang: "js", text: "# kein Titel"))
        XCTAssertEqual(blocks[8], .rule)
    }

    func testMarkdownInline() {
        XCTAssertEqual(NoteMarkdown.inline("**fett *und* mehr** `a*b*` 2 * 3 * 4 snake_case_name"), [
            .styled(.bold, [.text("fett "), .styled(.italic, [.text("und")]), .text(" mehr")]), .text(" "), .code("a*b*"), .text(" 2 * 3 * 4 snake_case_name"),
        ])
        XCTAssertEqual(NoteMarkdown.inline("[[wiki/Moos#Standort]], [Netz](https://a.example/b), [böse](javascript:x) #garten"), [
            .wikilink(NoteWikilink(note: "wiki/Moos.md", text: "Moos")), .text(", "), .link(url: "https://a.example/b", text: "Netz"), .text(", "), .text("böse"), .text(" "), .tag("garten"),
        ])
        XCTAssertEqual(NoteMarkdown.inline("[Boden](wiki/Guter%20Boden.md) https://a.example"), [
            .wikilink(NoteWikilink(note: "wiki/Guter Boden.md", text: "Boden")), .text(" "), .url("https://a.example"),
        ])
    }

    // MARK: Fragen stellen

    @MainActor
    func testAskSendsOnlyWhatIsSet() async throws {
        let transport = server()
        let store = AskStore(context: makeContext(transport, directory: try temporaryDirectory()))
        let empty = await store.ask("  \n")
        XCTAssertNil(empty)
        XCTAssertTrue(transport.requests.isEmpty, "leer nur mit Skill")

        let id = await store.ask(" Was ist Moos? ", web: true)
        XCTAssertEqual(id, "g9")
        _ = await store.ask("", skill: AskStore.crystallize, thread: "g1")
        XCTAssertEqual(actions(transport).map(formFields), [
            ["frage": "Was ist Moos?", "internet": "1"],
            ["frage": "", "skill": "wiki-crystallize", "id": "g1"],
        ])
    }

    @MainActor
    func testOfflineShowsTheLastStateAndReportsQuestions() async throws {
        let transport = server()
        let context = makeContext(transport, directory: try temporaryDirectory())
        await AskStore(context: context).load()
        await AskThreadStore(context: context, id: "g1").load()

        transport.respond(offline)
        let store = AskStore(context: context)
        await store.load()
        XCTAssertEqual(store.model?.skills.count, 3)
        XCTAssertTrue(store.state.isStale && store.state.isOffline)
        let thread = AskThreadStore(context: context, id: "g1")
        await thread.load()
        XCTAssertEqual(thread.thread?.turns.count, 2)
        let id = await store.ask("Und jetzt?")
        XCTAssertNil(id)
        XCTAssertEqual(context.toasts.toasts.last?.message, "Keine Verbindung zu Laterne. Nichts gespeichert.")
        XCTAssertFalse(store.isSending)
    }

    // MARK: Vorschläge

    @MainActor
    func testApplySendsTheTickedProposals() async throws {
        let transport = server()
        let store = AskThreadStore(context: makeContext(transport, directory: try temporaryDirectory()), id: "g1")
        await store.load()
        XCTAssertEqual(store.selection(turn: 1), [10, 11, 12, 13], "offene sind vorausgewählt")
        store.toggle(turn: 1, block: 11)
        await store.refresh()
        XCTAssertEqual(store.selection(turn: 1), [10, 12, 13], "Neuladen behält die Auswahl")
        XCTAssertTrue(actions(transport).isEmpty, "ohne „übernehmen“ wird nichts geschrieben")

        let ok = await store.apply(turn: 1)
        XCTAssertTrue(ok)
        let sent = try XCTUnwrap(actions(transport).first)
        XCTAssertEqual(path(of: sent), "/aktion/fragen/uebernehmen")
        XCTAssertEqual(formFields(sent), ["id": "g1", "turn": "1", "bloecke": "10,12,13"])
        XCTAssertEqual(transport.requests.last.map { path(of: $0) }, "/api/fragen", "danach neu geladen")

        await store.dismiss(turn: 1, block: 11)
        XCTAssertEqual(actions(transport).last.map(formFields), ["id": "g1", "turn": "1", "block": "11"])
        for block in [10, 12, 13] { store.toggle(turn: 1, block: block) }
        let count = actions(transport).count
        let none = await store.apply(turn: 1)
        XCTAssertFalse(none)
        XCTAssertEqual(actions(transport).count, count, "ohne Auswahl geht nichts raus")
    }

    /// Ältere Server zählen `open` nicht und nehmen nur einen Vorschlag je Anfrage.
    @MainActor
    func testApplyOnOlderServerStopsAtTheFirstError() async throws {
        let body = try XCTUnwrap(String(data: fixture("fragen-gespraech"), encoding: .utf8)).replacingOccurrences(of: #""open": 4"#, with: #""alt": 4"#)
        let transport = FakeTransport { request in
            if path(of: request) == "/api/fragen" { return (200, json(body)) }
            if formFields(request)["block"] == "11" { return (409, json(#"{"error":"action_failed","message":"Die Stelle fehlt"}"#)) }
            return (200, json(#"{"ok":true,"message":"Übernommen"}"#))
        }
        let context = makeContext(transport, directory: try temporaryDirectory())
        let store = AskThreadStore(context: context, id: "g1")
        await store.load()
        let ok = await store.apply(turn: 1)
        XCTAssertFalse(ok)
        XCTAssertEqual(actions(transport).map { formFields($0)["block"] }, ["10", "11"])
        XCTAssertEqual(context.toasts.toasts.last?.message, "Die Stelle fehlt")
        XCTAssertEqual(transport.requests.last.map { path(of: $0) }, "/api/fragen", "auch nach einem Fehler neu geladen")
    }

    /// Eine Abfrage von vor der Aktion, die erst danach ankommt, überschreibt den neuen Stand nicht.
    @MainActor
    func testLateReplyFromBeforeTheActionIsIgnored() async throws {
        let transport = server()
        let store = AskThreadStore(context: makeContext(transport, directory: try temporaryDirectory()), id: "g1")
        await store.load()
        transport.hold = true
        let poll = Task { await store.refresh() }
        await waitUntil { transport.heldCount == 1 }
        transport.hold = false
        await store.dismiss(turn: 1, block: 11)
        let late = try fixture("fragen-laeuft")
        transport.respond { _ in (200, late) }
        transport.release()
        await poll.value
        XCTAssertEqual(store.thread?.title, "Moos im Garten")
    }

    @MainActor
    func testDeleteAndMissingThreadForgetTheSavedState() async throws {
        let transport = server()
        let context = makeContext(transport, directory: try temporaryDirectory())
        let store = AskThreadStore(context: context, id: "g1")
        await store.load()
        XCTAssertNotNil(context.snapshots.load("fragen/g1"))
        let deleted = await store.delete()
        XCTAssertTrue(deleted)
        XCTAssertEqual(actions(transport).last.map { path(of: $0) }, "/aktion/fragen/loeschen")
        XCTAssertNil(context.snapshots.load("fragen/g1"))

        await store.load()
        transport.respond { _ in (404, json(#"{"ok":false,"error":"not_found"}"#)) }
        await store.refresh()
        XCTAssertTrue(store.isNotFound)
        XCTAssertNil(context.snapshots.load("fragen/g1"))
    }

    func testRoute() {
        XCTAssertEqual(PageRoute(webPath: "/fragen"), .ask(thread: nil))
        XCTAssertEqual(PageRoute(webPath: "/fragen?id=g1#antwort-3"), .ask(thread: "g1"))
        XCTAssertEqual(PageRoute.ask(thread: "g1").webPath, "/fragen?id=g1")
    }
}
