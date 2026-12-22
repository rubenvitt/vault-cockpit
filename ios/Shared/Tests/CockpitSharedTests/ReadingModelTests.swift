import Foundation
import XCTest
@testable import CockpitShared

/// Die Fixtures `lesen-*.json` sind echte Antworten von `/api/lesen/…` und `/aktion/lesen/…`
/// (test/lesen-app-json.test.js rechnet mit demselben Server).
final class ReadingModelTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ name: String) throws -> T {
        try JSONDecoder().decode(T.self, from: try fixture(name))
    }

    // MARK: Eingang und Stapel

    /// „Nur lesen“ am Dokument (`noIngest`); ältere Server schicken das Feld nicht.
    func testReadOnlyDoc() throws {
        let base = #"{"id": "d", "url": "https://news.test/1", "kind": "feed", "kindLabel": "Feed-Eintrag", "wordCount": 0, "readingMinutes": 2, "status": "stapel", "progress": 0, "scrollAnchor": 0, "topics": [], "savedAt": "2026-11-02T10:00:00Z""#
        let readOnly = try JSONDecoder().decode(StackItem.self, from: Data((base + #", "noIngest": true}"#).utf8))
        XCTAssertTrue(readOnly.isReadOnly)
        let old = try JSONDecoder().decode(StackItem.self, from: Data((base + "}").utf8))
        XCTAssertFalse(old.isReadOnly)
    }

    func testInbox() throws {
        let model = try decode(ReadingInboxModel.self, "lesen-eingang")
        let card = try XCTUnwrap(model.doc)
        XCTAssertEqual(card.id, "64e6253f-0e9a-4a0b-8b7b-ea1e7ec0575d")
        XCTAssertEqual(card.title, "Neu im Blog: Feeds ordnen")
        XCTAssertEqual(card.kindLabel, "Feed-Eintrag")
        XCTAssertEqual(card.status, .inbox)
        XCTAssertEqual(card.readingMinutes, 5)
        XCTAssertEqual(card.topics, ["Technik"])
        XCTAssertEqual(card.siteLabel, "Beispiel-Blog")
        XCTAssertEqual(card.why, "Feed Beispiel-Blog, abonniert im Oktober 2026")
        XCTAssertEqual(card.savedLabel, "23. Okt.")
        XCTAssertEqual(card.feed?.groupId, "f60a3c79-3a3c-4e05-bda2-4c565b140c5f")
        XCTAssertEqual(model.left, 1)
        XCTAssertFalse(model.more)
        XCTAssertEqual(model.today.seen, 1)
        XCTAssertEqual(model.today.total, 2)
        XCTAssertEqual(model.today.last?.title, "Newsletter Oktober")
        XCTAssertEqual(model.progressLabel, "Heute 1 von 2 gesichtet")
        XCTAssertEqual(model.undo, UndoAction(action: "/aktion/lesen/sortieren", fields: ["id": "2f94c7c3-f257-413a-be3a-365c29ddcb50", "ziel": "eingang"]))
        XCTAssertNil(model.filter.gruppe)
        XCTAssertEqual(model.groups.map(\.name), ["Technik", "Gesellschaft"])
        XCTAssertEqual(model.groups.map(\.count), [1, 0])
        XCTAssertTrue(model.showGroups)
        XCTAssertTrue(model.vault)

        // Ältere Server: kein Vorrat, kein Vorschlag, „Ablegen“ nach `vault`.
        XCTAssertEqual(model.next, [])
        XCTAssertNil(model.doc?.suggestion)
        XCTAssertNil(model.vaultEnabled)
        XCTAssertTrue(model.doc.map(model.canFile) ?? false)
        XCTAssertEqual(model.progress, 0.5)

        let queue = try decode(ReadingInboxModel.self, "lesen-eingang-vorrat")
        XCTAssertEqual(queue.next.map(\.displayTitle), ["Zweite Karte", "Dritte Karte"])
        let suggestion = try XCTUnwrap(queue.doc?.suggestion)
        XCTAssertEqual(suggestion.choice, "stapel")
        XCTAssertEqual(suggestion.decision, .stapel)
        XCTAssertEqual(suggestion.label, "Stapel")
        XCTAssertEqual(suggestion.percent, 72)
        XCTAssertEqual(suggestion.percentLabel, "72 %")
        XCTAssertEqual(suggestion.share("lesen"), 0.18)
        XCTAssertEqual(suggestion.share("gibt-es-nicht"), 0)
        XCTAssertEqual(suggestion.near, 2.1)
        XCTAssertEqual(suggestion.spokenLabel, "Vorschlag: Stapel, 72 Prozent")
        XCTAssertEqual(queue.next[0].suggestion?.decision, .weg)
        XCTAssertNil(queue.next[1].suggestion)
        XCTAssertFalse(queue.canFile(queue.next[0]), "aus einem Feed „nur lesen“")
        XCTAssertTrue(queue.canFile(queue.next[1]))

        let group = try decode(ReadingInboxModel.self, "lesen-eingang-gruppe")
        XCTAssertEqual(group.filter.gruppe, "f60a3c79-3a3c-4e05-bda2-4c565b140c5f")
        XCTAssertNil(group.undo)
        XCTAssertNil(group.today.last)

        let empty = try decode(ReadingInboxModel.self, "lesen-eingang-leer")
        XCTAssertNil(empty.doc)
        XCTAssertEqual(empty.left, 0)
        XCTAssertEqual(empty.filter.gruppe, ReadingGroupFilter.noFeed)
    }

    func testStack() throws {
        let all = try decode(ReadingStackModel.self, "lesen-stapel")
        XCTAssertNil(all.zeit)
        XCTAssertEqual(all.sort, "passt")
        XCTAssertEqual(all.windows, [5, 15, 30, 60])
        XCTAssertEqual(all.sorts.map(\.label), ["Passt jetzt", "Neueste", "Kürzeste"])
        XCTAssertEqual(all.count, 4)
        XCTAssertNil(all.window)
        XCTAssertEqual(all.items.map(\.remaining), [2, 8, 7, 45])
        XCTAssertEqual(all.items.map(\.started), [true, true, false, false])
        XCTAssertEqual(all.items[1].scrollAnchor, 186)
        XCTAssertEqual(all.items[1].meta, "Weiterlesen · noch 8 Min. · Blatt")
        XCTAssertEqual(all.items[2].meta, "7 Min. · Zeit")
        // Restzeit wie der Server.
        XCTAssertEqual(all.items.map(\.doc.remainingMinutes), [2, 8, 7, 45])

        let window = try decode(ReadingStackModel.self, "lesen-stapel-zeit")
        XCTAssertEqual(window.zeit, 15)
        XCTAssertEqual(window.window, StackWindow(used: 10, of: 15, more: 2, fits: true))
        XCTAssertEqual(window.items.count, 2)

        let none = try decode(ReadingStackModel.self, "lesen-stapel-nichts-passt")
        XCTAssertEqual(none.window?.fits, false)
        XCTAssertEqual(none.items.map(\.title), ["Vom langsamen Lesen"])
        XCTAssertEqual(none.filter.gruppe, "ohne")

        let short = try decode(ReadingStackModel.self, "lesen-stapel-kurz")
        XCTAssertEqual(short.sort, "kurz")
    }

    // MARK: Leseansicht

    func testDoc() throws {
        let model = try decode(ReadingDocModel.self, "lesen-doc")
        XCTAssertEqual(model.doc.id, "1031d266-e30f-4163-af2c-483c2fe68816")
        XCTAssertEqual(model.doc.rest, "noch 8 min")
        XCTAssertEqual(model.doc.remaining, 8)
        XCTAssertEqual(model.doc.author, "Ada Beispiel")
        XCTAssertEqual(model.anchor, 186)
        XCTAssertEqual(model.weiter, 187)
        XCTAssertEqual(model.blocks.map(\.kind), [.heading, .paragraph, .image, .caption, .heading, .listItem, .listItem, .listItem, .listItem, .listItem, .quote, .code, .rule, .row, .row, .paragraph])
        XCTAssertEqual(model.blocks[0].level, 2)
        XCTAssertEqual(model.blocks[1].runs.map(\.italic), [false, true, false, false, false, false, false])
        XCTAssertEqual(model.blocks[1].runs[3].bold, true)
        XCTAssertEqual(model.blocks[1].runs[5].link, "https://example.org/studie")
        XCTAssertEqual(model.blocks[2].src, "https://blatt.example.org/bilder/stapel.jpg")
        XCTAssertEqual(model.blocks[2].alt, "Ein Stapel Bücher")
        XCTAssertTrue(model.blocks[2].runs.isEmpty)
        XCTAssertEqual(model.blocks[5].ordered, true)
        XCTAssertEqual(model.blocks[5].number, 1)
        XCTAssertEqual(model.blocks[7].depth, 2)
        XCTAssertNil(model.blocks[7].number)
        XCTAssertEqual(model.blocks[11].runs.first?.code, true)
        XCTAssertTrue(model.blocks[13].header)
        XCTAssertFalse(model.blocks[14].header)
        XCTAssertEqual(model.blocks[13].runs.filter(\.extra).map(\.text), ["\t", "\t"])
        XCTAssertEqual(model.blocks[15].runs[1].extra, true)
        XCTAssertEqual(model.blocks[15].runs[3].strike, true)

        XCTAssertEqual(model.counts.stapel, 4)
        XCTAssertEqual(model.stack.count, 4)
        XCTAssertEqual(model.stack.filter(\.current).map(\.id), [model.doc.id])
        XCTAssertEqual(model.nav, "stapel")
        XCTAssertEqual(model.decisions, ReaderDecisions(fertig: true, vault: true, zurueck: false))
        XCTAssertEqual(ReaderDecisions.of(status: model.doc.status, vault: true), model.decisions)

        let bare = try decode(ReadingDocModel.self, "lesen-doc-ohne-text")
        XCTAssertEqual(bare.doc.rest, "")
        XCTAssertNil(bare.doc.remaining)
        XCTAssertEqual(bare.blocks.first?.displayText, "Nur der Anriss ist da.")
        XCTAssertNil(bare.nav)
        XCTAssertEqual(bare.decisions, ReaderDecisions.of(status: .archive, vault: true))
    }

    /// Neuere Server schicken die Felder von Folgen und Markierungen nicht mehr. Dass alte Antworten
    /// und gespeicherte Stände weiter laden, zeigen die Fixtures: Sie enthalten sie noch.
    func testDecodesWithoutTheRemovedFields() throws {
        func stripped(_ name: String, _ keys: [String]) throws -> Data {
            var root = try XCTUnwrap(JSONSerialization.jsonObject(with: try fixture(name)) as? [String: Any])
            for key in keys { XCTAssertNotNil(root.removeValue(forKey: key), "\(name): \(key)") }
            return try JSONSerialization.data(withJSONObject: root)
        }
        let decoder = JSONDecoder()
        XCTAssertEqual(try decoder.decode(ReadingDocModel.self, from: stripped("lesen-doc", ["highlights", "ranges"])), try decode(ReadingDocModel.self, "lesen-doc"))
        XCTAssertEqual(try decoder.decode(ReadingStackModel.self, from: stripped("lesen-stapel", ["episodes", "listenZeit", "episodeZeit"])), try decode(ReadingStackModel.self, "lesen-stapel"))

        // „Weiter“ verliert dazu die Stufe „Anhören“ samt Zähler.
        var weiter = try XCTUnwrap(JSONSerialization.jsonObject(with: stripped("lesen-weiter", ["episodes"])) as? [String: Any])
        weiter["stages"] = try XCTUnwrap(weiter["stages"] as? [[String: Any]]).filter { $0["key"] as? String != "anhoeren" }
        var counts = try XCTUnwrap(weiter["counts"] as? [String: Any])
        XCTAssertNotNil(counts.removeValue(forKey: "anhoeren"))
        weiter["counts"] = counts
        let new = try decoder.decode(WeiterModel.self, from: JSONSerialization.data(withJSONObject: weiter))
        let old = try decode(WeiterModel.self, "lesen-weiter")
        XCTAssertEqual(new.visibleStages, old.visibleStages)
        XCTAssertEqual(new.counts, old.counts)
        XCTAssertEqual(new.next, old.next)
    }

    // MARK: Antworten der Aktionen

    func testActionResponses() throws {
        let sort = try decode(ReadingActionResponse.self, "lesen-aktion-sortieren")
        XCTAssertEqual(sort.message, "Weg: Newsletter Oktober")
        XCTAssertEqual(sort.doc?.status, .gone)
        XCTAssertEqual(sort.undo?.fields["ziel"], "eingang")
        XCTAssertNil(sort.redirect)

        let progress = try decode(ReadingActionResponse.self, "lesen-aktion-fortschritt")
        XCTAssertEqual(progress.message, "")
        XCTAssertEqual(progress.progress, 0.42)

        let saved = try decode(ReadingActionResponse.self, "lesen-aktion-speichern")
        XCTAssertEqual(saved.doc?.title, "Vom Speichern")
        XCTAssertEqual(saved.doc?.status, .inbox)
    }

    // MARK: Wege

    func testReadingRoutes() {
        XCTAssertEqual(ReadingRoute(webPath: "/lesen"), .weiter, "wie im Web: /lesen führt zu „Weiter“")
        XCTAssertEqual(ReadingRoute(webPath: "/lesen/eingang?gruppe=ohne"), .inbox(group: "ohne"))
        XCTAssertEqual(ReadingRoute(webPath: "/lesen/stapel?zeit=15&gruppe=g1"), .stack(StackQuery(zeit: 15, group: "g1")))
        XCTAssertEqual(ReadingRoute(webPath: "/lesen/doc?id=abc#weiter"), .reader(id: "abc", resume: true))
        XCTAssertEqual(ReadingRoute(webPath: "/lesen/doc?id=abc#h-x1"), .reader(id: "abc", resume: false), "alter Link auf eine Markierung: der Text von oben")
        XCTAssertNil(ReadingRoute(webPath: "/lesen/doc"))
        XCTAssertEqual(ReadingRoute(webPath: "/lesen/hinzufuegen"), .add)
        // Gestrichene Seiten: alte Links landen im Lesen.
        for old in ["/lesen/markiert?thema=Lesen", "/lesen/wiedersehen?woche=2026-W43", "/lesen/folgen", "/lesen/folgen/neu?zeit=15", "/lesen/hoeren?zeit=30"] {
            XCTAssertEqual(ReadingRoute(webPath: old), .weiter, old)
        }
        // Feeds und Wissen bleiben Web.
        XCTAssertNil(ReadingRoute(webPath: "/lesen/feeds"))
        XCTAssertNil(ReadingRoute(webPath: "/wissen"))
        XCTAssertNil(ReadingRoute(webPath: "//fremd.example/lesen"))

        XCTAssertEqual(ReadingRoute.reader(id: "abc", resume: true).webPath, "/lesen/doc?id=abc#weiter")
        XCTAssertEqual(ReadingRoute.stack(StackQuery(zeit: 5, sort: "kurz")).webPath, "/lesen/stapel?zeit=5&sort=kurz")
        XCTAssertEqual(ReadingRoute.inbox(group: nil).webPath, "/lesen/eingang")
        for route: ReadingRoute in [.inbox(group: "g"), .ingestReview(id: "d"), .reader(id: "d", resume: false)] {
            XCTAssertEqual(ReadingRoute(webPath: route.webPath), route)
        }
    }
}
