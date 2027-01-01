import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import CockpitShared

final class SheetStoreTests: XCTestCase {
    /// Tag der Uhr aus `makeContext`; das Beispiel vom Server bekommt dieses Datum.
    private let today = CockpitFormat.dayString(Date(timeIntervalSince1970: 1_792_000_000), in: .current)

    private func dayJSON(planState: String = "open") throws -> Data {
        var text = String(decoding: try fixture("blatt"), as: UTF8.self)
        let date = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])["date"] as! String
        text = text.replacingOccurrences(of: date, with: today)
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
        var plan = object["plan"] as! [String: Any]
        plan["state"] = planState
        object["plan"] = plan
        return try JSONSerialization.data(withJSONObject: object)
    }

    private func reply(state: String) throws -> Data {
        let day = try JSONSerialization.jsonObject(with: dayJSON(planState: state)) as! [String: Any]
        return try JSONSerialization.data(withJSONObject: ["ok": true, "message": "Angekommen", "sheet": day["plan"]!])
    }

    func testDecodesServerAnswerWithSuggestionsByKind() throws {
        let day = try CockpitAPI.decode(SheetDay.self, from: dayJSON())
        let plan = try XCTUnwrap(day.plan)
        let sort = try XCTUnwrap(plan.blocks.first { $0.kind == .sort })
        XCTAssertFalse(try XCTUnwrap(sort.suggestion?.buckets?["today"]).isEmpty)
        let slot = try XCTUnwrap(plan.blocks.first { $0.kind == .timeslot })
        XCTAssertNotNil(slot.suggestion?.from)
        let compare = try XCTUnwrap(day.review?.blocks.first { $0.kind == .compare })
        XCTAssertEqual(compare.suggestion?.items?.values.first, "reached")
        XCTAssertNotNil(day.review?.evaluation?.question)
        XCTAssertEqual(day.also, ["Steuer abgeben"])
        XCTAssertEqual(day.later, [])
        // Der Entwurf speichert den Bogen selbst: einmal hin und zurück ändert nichts.
        XCTAssertEqual(try JSONDecoder().decode(DaySheet.self, from: JSONEncoder().encode(plan)), plan)
    }

    /// Der Planungsbogen des Beispiels als Interview: jeder Baustein ein Abschnitt.
    private func interviewJSON(refining: Int? = nil, at: Int = 0, draft: [String: Any]? = nil) throws -> (Data, [String]) {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: dayJSON()) as? [String: Any])
        var plan = object["plan"] as! [String: Any]
        let ids = (plan["blocks"] as! [[String: Any]]).map { $0["id"] as! String }
        var interview: [String: Any] = ["steps": ids.map { [$0] }, "at": at, "bridges": ["1": "Du nennst den Zahnarzt."]]
        if let refining { interview["refining"] = refining }
        plan["interview"] = interview
        if let draft { plan["draft"] = draft }
        object["plan"] = plan
        return (try JSONSerialization.data(withJSONObject: object), ids)
    }

    @MainActor
    func testInterviewSavesEachSectionAndWaitsForClaudeOnlyIfWanted() async throws {
        let (first, ids) = try interviewJSON()
        XCTAssertGreaterThan(ids.count, 1)
        let (sharpening, _) = try interviewJSON(refining: 1, at: 1)
        let transport = FakeTransport { _ in (200, first) }
        let directory = try temporaryDirectory()
        let store = SheetStore(context: makeContext(transport, directory: directory), drafts: SheetDrafts(directory: directory.appending(path: "Boegen")), pollInterval: .milliseconds(10))
        await store.load()
        let plan = try XCTUnwrap(store.sheet(.plan))
        XCTAssertEqual(store.step(of: plan), 0)
        XCTAssertEqual(plan.blocks(ofStep: 0).map(\.id), [ids[0]])
        XCTAssertEqual(plan.interview?.bridge(1), "Du nennst den Zahnarzt.")
        let block = plan.blocks(ofStep: 0)[0]
        store.set(try XCTUnwrap(block.suggestion), for: block, in: plan)

        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: sharpening) as? [String: Any])
        let reply = try JSONSerialization.data(withJSONObject: ["ok": true, "message": "Gesichert", "sheet": object.removeValue(forKey: "plan")!])
        transport.respond { request in (200, request.httpMethod == "POST" ? reply : sharpening) }
        await store.next(plan)
        let post = try XCTUnwrap(transport.requests.last { $0.httpMethod == "POST" })
        XCTAssertEqual(post.url?.path(), "/aktion/blatt/abschnitt")
        let fields = formFields(post)
        XCTAssertEqual(fields["abschnitt"], "0")
        XCTAssertTrue(try XCTUnwrap(fields["antworten"]).contains(ids[0]))
        let now = try XCTUnwrap(store.sheet(.plan))
        XCTAssertEqual(store.step(of: now), 1)
        XCTAssertTrue(store.waitsForRefinement(now))
        store.skipRefinement(now)
        XCTAssertFalse(store.waitsForRefinement(now))
        store.back(now)
        XCTAssertEqual(store.step(of: now), 0)
        store.stop()
    }

    @MainActor
    func testInterviewSendsOwnWordsEvenBesideASuggestion() async throws {
        let (first, ids) = try interviewJSON()
        let transport = FakeTransport { _ in (200, first) }
        let directory = try temporaryDirectory()
        let store = SheetStore(context: makeContext(transport, directory: directory), drafts: SheetDrafts(directory: directory.appending(path: "Boegen")), pollInterval: .milliseconds(10))
        await store.load()
        let plan = try XCTUnwrap(store.sheet(.plan))
        let block = plan.blocks(ofStep: 0)[0]
        var value = store.answer(block, in: plan).value
        value.remark = "Nur vormittags"
        store.set(value, confirmed: false, for: block, in: plan)
        XCTAssertFalse(store.answer(block, in: plan).confirmed, "eigene Worte bestätigen keinen Vorschlag")
        await store.next(plan)
        let post = try XCTUnwrap(transport.requests.last { $0.httpMethod == "POST" })
        let sent = try XCTUnwrap(formFields(post)["antworten"])
        XCTAssertTrue(sent.contains(ids[0]) && sent.contains("Nur vormittags"))
        XCTAssertTrue(sent.contains("\"confirmed\":false"))
        store.stop()
    }

    @MainActor
    func testInterviewAnswersFromTheServerCountAsConfirmed() async throws {
        let (data, ids) = try interviewJSON(at: 1, draft: [:])
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var plan = object["plan"] as! [String: Any]
        let note = try XCTUnwrap((plan["blocks"] as! [[String: Any]]).first { $0["kind"] as? String == "text" || $0["kind"] as? String == "choice" })
        plan["draft"] = [note["id"] as! String: ["text": "Von unterwegs"]]
        object["plan"] = plan
        let day = try JSONSerialization.data(withJSONObject: object)
        let transport = FakeTransport { _ in (200, day) }
        let directory = try temporaryDirectory()
        let store = SheetStore(context: makeContext(transport, directory: directory), drafts: SheetDrafts(directory: directory.appending(path: "Boegen")))
        await store.load()
        let sheet = try XCTUnwrap(store.sheet(.plan))
        XCTAssertEqual(store.step(of: sheet), Swift.min(1, ids.count - 1), "der erste offene Abschnitt")
        let block = try XCTUnwrap(sheet.blocks.first { $0.id == note["id"] as? String })
        XCTAssertEqual(store.answer(block, in: sheet), SheetAnswer(value: SheetValue(text: "Von unterwegs"), confirmed: true))
        store.stop()
    }

    func testUnknownBlockBecomesText() throws {
        let json = Data(#"{"id":"x","kind":"hologramm","use":"note","question":"?","suggestion":{"a":1}}"#.utf8)
        XCTAssertEqual(try JSONDecoder().decode(SheetBlock.self, from: json).kind, .text)
    }

    func testChecksForListsTakeFurtherItems() throws {
        func block(_ kind: String, _ use: String) throws -> SheetBlock {
            try JSONDecoder().decode(SheetBlock.self, from: Data(#"{"id":"x","kind":"\#(kind)","use":"\#(use)","question":"?","options":[{"id":"a","text":"A"}]}"#.utf8))
        }
        XCTAssertTrue(try block("checks", "also").takesItems)
        XCTAssertTrue(try block("checks", "travel").takesItems)
        XCTAssertFalse(try block("checks", "note").takesItems)
        XCTAssertFalse(try block("text", "later").takesItems)
    }

    @MainActor
    func testDraftSurvivesRestartAndIsSentOnceWhenOnline() async throws {
        let day = try dayJSON()
        let transport = FakeTransport { _ in (200, day) }
        let directory = try temporaryDirectory()
        let context = makeContext(transport, directory: directory)
        let files = SheetDrafts(directory: directory.appending(path: "Boegen"))
        let store = SheetStore(context: context, drafts: files)
        await store.load()
        let plan = try XCTUnwrap(store.sheet(.plan))
        let block = try XCTUnwrap(plan.blocks.first { $0.kind == .sort })
        XCTAssertFalse(store.answer(block, in: plan).confirmed, "Vorbelegtes gilt erst nach Bestätigung")
        store.set(try XCTUnwrap(block.suggestion), for: block, in: plan)

        // Flugmodus: abschicken, App beenden.
        transport.respond { _ in throw URLError(.notConnectedToInternet) }
        await store.submit(plan)
        XCTAssertEqual(store.waiting.count, 1)
        store.stop()

        // Neustart ohne Netz: letzter Stand mit Uhrzeit, Bogen wartet noch.
        let again = SheetStore(context: context, drafts: files, pollInterval: .milliseconds(10))
        await again.load()
        XCTAssertEqual(again.day?.date, today)
        XCTAssertTrue(again.state.isStale)
        XCTAssertNotNil(again.state.lastUpdated)
        let waiting = try XCTUnwrap(again.waiting.first)

        // Netz zurück: genau eine Sendung mit derselben Kennung.
        let done = try reply(state: "done"), later = try dayJSON(planState: "done")
        transport.respond { request in (200, request.httpMethod == "POST" ? done : later) }
        let before = transport.requests.count
        await again.refresh()
        await again.refresh()
        let posts = transport.requests[before...].filter { $0.httpMethod == "POST" }
        XCTAssertEqual(posts.count, 1)
        let fields = formFields(try XCTUnwrap(posts.first))
        XCTAssertEqual(fields["sendung"], waiting.sendID)
        XCTAssertTrue(try XCTUnwrap(fields["antworten"]).contains(#""confirmed":true"#))
        XCTAssertTrue(files.all().isEmpty)
        XCTAssertEqual(again.sheet(.plan)?.state, .done)
        again.stop()
    }

    @MainActor
    func testAnswersToAReplacedSheetStayReachableAndSpokenTextCountsOnce() async throws {
        let old = try dayJSON()
        let transport = FakeTransport { _ in (200, old) }
        let directory = try temporaryDirectory()
        let store = SheetStore(context: makeContext(transport, directory: directory), drafts: SheetDrafts(directory: directory.appending(path: "Boegen")))
        await store.load()
        let plan = try XCTUnwrap(store.sheet(.plan))
        let block = try XCTUnwrap(plan.blocks.first { $0.kind == .text })
        let draft = store.openDraft(for: plan)
        XCTAssertTrue(store.append("Wichtig", recording: "r1", toBlock: block.id, draftID: draft))
        XCTAssertTrue(store.append("Wichtig", recording: "r1", toBlock: block.id, draftID: draft))
        XCTAssertEqual(store.answer(block, in: plan).value.text, "Wichtig")
        XCTAssertTrue(store.outdated(.plan).isEmpty)

        var object = try JSONSerialization.jsonObject(with: old) as! [String: Any]
        var next = object["plan"] as! [String: Any]
        next["revision"] = plan.revision + 1
        object["plan"] = next
        let renewed = try JSONSerialization.data(withJSONObject: object)
        transport.respond { _ in (200, renewed) }
        await store.refresh()
        XCTAssertEqual(store.outdated(.plan).first?.answers[block.id]?.value.text, "Wichtig")

        // Übernehmen: dieselbe Antwort in der neuen Fassung, die alte ist weg.
        let outdated = try XCTUnwrap(store.outdated(.plan).first)
        XCTAssertEqual(store.adopt(outdated), 1)
        let current = try XCTUnwrap(store.sheet(.plan))
        XCTAssertEqual(current.revision, plan.revision + 1)
        XCTAssertEqual(store.answer(block, in: current), SheetAnswer(value: SheetValue(text: "Wichtig"), confirmed: true))
        XCTAssertTrue(store.outdated(.plan).isEmpty)
        store.stop()
    }

    @MainActor
    func testWeeklySheetsShowUpAndTheirDraftsAreNotLeftovers() async throws {
        var object = try JSONSerialization.jsonObject(with: dayJSON()) as! [String: Any]
        let date = object["date"] as! String
        let day = try XCTUnwrap(CockpitFormat.day(from: date, in: .current))
        let toMonday = (Calendar.current.component(.weekday, from: day) + 5) % 7
        let monday = CockpitFormat.dayString(try XCTUnwrap(Calendar.current.date(byAdding: .day, value: -toMonday, to: day)), in: .current)
        let before = CockpitFormat.dayString(try XCTUnwrap(Calendar.current.date(byAdding: .day, value: -toMonday - 7, to: day)), in: .current)
        var sheet = object["plan"] as! [String: Any]
        sheet["id"] = "\(before)-weekReview"
        sheet["kind"] = "weekReview"
        sheet["date"] = before
        sheet["state"] = "open"
        object["weekly"] = ["plan": ["date": monday, "busy": false, "ok": false, "hint": "Kein Feuersturm"], "review": ["date": before, "busy": false, "ok": true, "sheet": sheet]]
        let json = try JSONSerialization.data(withJSONObject: object)
        let transport = FakeTransport { _ in (200, json) }
        let directory = try temporaryDirectory()
        let store = SheetStore(context: makeContext(transport, directory: directory), drafts: SheetDrafts(directory: directory.appending(path: "Boegen")))
        await store.load(date)
        let review = try XCTUnwrap(store.sheet(.weekReview))
        XCTAssertNil(store.sheet(.weekPlan))
        XCTAssertEqual(store.day?.weekly?.plan.hint, "Kein Feuersturm")
        let block = try XCTUnwrap(review.blocks.first { $0.kind == .text })
        store.set(SheetValue(text: "Gut"), for: block, in: review)
        XCTAssertTrue(store.unfinished.isEmpty, "steht schon als eigener Bogen auf dem Blatt")
        XCTAssertEqual(store.openingDay(review), date)
        store.stop()
    }

    @MainActor
    func testRitualLeavesTheSheetWhenNotDueButItsDraftSurvives() async throws {
        var object = try JSONSerialization.jsonObject(with: dayJSON()) as! [String: Any]
        var sheet = object["plan"] as! [String: Any]
        sheet["id"] = "2026-02-08-cycleRetro"
        sheet["kind"] = "cycleRetro"
        sheet["date"] = "2026-02-08"
        object["rituals"] = [["kind": "cycleRetro", "date": "2026-02-08", "title": "Zyklus 1", "ok": true, "busy": false, "sheet": sheet]]
        let offered = try JSONSerialization.data(withJSONObject: object)
        object["rituals"] = [Any]()
        let dropped = try JSONSerialization.data(withJSONObject: object)
        let transport = FakeTransport { _ in (200, offered) }
        let directory = try temporaryDirectory()
        let store = SheetStore(context: makeContext(transport, directory: directory), drafts: SheetDrafts(directory: directory.appending(path: "Boegen")))
        await store.load()
        XCTAssertEqual(store.rituals, [.cycleRetro])
        let shown = try XCTUnwrap(store.sheet(.cycleRetro))
        XCTAssertEqual(store.openingDay(shown), today)
        let block = try XCTUnwrap(shown.blocks.first { $0.kind == .text })
        store.set(SheetValue(text: "Beispiel"), for: block, in: shown)
        XCTAssertTrue(store.unfinished.isEmpty)
        transport.respond { _ in (200, dropped) }
        await store.refresh()
        XCTAssertEqual(store.rituals, [], "steht nicht mehr an, also nicht auf dem Blatt")
        XCTAssertEqual(store.draft(for: shown)?.answers[block.id]?.value.text, "Beispiel", "die Antworten bleiben auf dem Gerät")
        transport.respond { _ in (200, offered) }
        await store.refresh()
        XCTAssertEqual(store.rituals, [.cycleRetro])
        XCTAssertEqual(store.answer(block, in: try XCTUnwrap(store.sheet(.cycleRetro))).value.text, "Beispiel", "kommt es wieder, sind sie da")
        store.stop()
    }

    @MainActor
    func testUnknownRitualKindFromANewerServerIsLeftOut() async throws {
        var object = try JSONSerialization.jsonObject(with: dayJSON()) as! [String: Any]
        var sheet = object["plan"] as! [String: Any]
        sheet["id"] = "2026-02-08-somethingNew"
        sheet["kind"] = "somethingNew"
        sheet["date"] = "2026-02-08"
        object["rituals"] = [["kind": "somethingNew", "date": "2026-02-08", "title": "Neu", "ok": true, "busy": false, "sheet": sheet]]
        let offered = try JSONSerialization.data(withJSONObject: object)
        let transport = FakeTransport { _ in (200, offered) }
        let directory = try temporaryDirectory()
        let store = SheetStore(context: makeContext(transport, directory: directory), drafts: SheetDrafts(directory: directory.appending(path: "Boegen")))
        await store.load()
        XCTAssertNotNil(store.day, "der Tag lädt trotzdem")
        XCTAssertEqual(store.rituals, [])
        store.stop()
    }

    @MainActor
    func testRejectedAnswersStayReadable() async throws {
        let day = try dayJSON()
        let transport = FakeTransport { _ in (200, day) }
        let directory = try temporaryDirectory()
        let files = SheetDrafts(directory: directory.appending(path: "Boegen"))
        let store = SheetStore(context: makeContext(transport, directory: directory), drafts: files)
        await store.load()
        let plan = try XCTUnwrap(store.sheet(.plan))
        store.set(SheetValue(text: "Wichtig"), for: plan.blocks[0], in: plan)
        transport.respond { _ in (409, json(#"{"error":"action_failed","message":"Es gibt einen neueren Bogen."}"#)) }
        await store.submit(plan)
        XCTAssertEqual(store.rejected.first?.error, "Es gibt einen neueren Bogen.")
        XCTAssertEqual(files.all().first?.answers[plan.blocks[0].id]?.value.text, "Wichtig")
        XCTAssertTrue(store.waiting.isEmpty)
        store.stop()
    }

    @MainActor
    func testInboxAnswerLandsInTheDraftOnceAndRedirectUpdatesTheRow() async throws {
        var object = try JSONSerialization.jsonObject(with: dayJSON()) as! [String: Any]
        var plan = object["plan"] as! [String: Any]
        plan["state"] = "open"
        object["plan"] = plan
        let blocks = plan["blocks"] as! [[String: Any]]
        let block = blocks[0]["id"] as! String
        object["inbox"] = [
            ["id": "a", "text": "Die Karte", "at": "2026-02-10T07:00:00Z", "state": "answer", "where": "Was brauchst du?", "answer": ["sheet": plan["id"]!, "block": block]],
            ["id": "b", "text": "Fenster putzen", "at": "2026-02-10T07:01:00Z", "state": "open"],
        ]
        let day = try JSONSerialization.data(withJSONObject: object)
        let transport = FakeTransport { request in
            switch request.url?.path() {
            case "/aktion/eingang/uebernommen": (200, json(#"{"ok":true,"message":"","item":{"id":"a","text":"Die Karte","at":"2026-02-10T07:00:00Z","state":"filed","target":"answer","where":"Was brauchst du?"}}"#))
            case "/aktion/eingang/umlenken": (200, json(#"{"ok":true,"message":"Liegt jetzt hier: Aufgabe","item":{"id":"b","text":"Fenster putzen","at":"2026-02-10T07:01:00Z","state":"filed","target":"task","where":"Aufgabe"}}"#))
            default: (200, day)
            }
        }
        let directory = try temporaryDirectory()
        let store = SheetStore(context: makeContext(transport, directory: directory), drafts: SheetDrafts(directory: directory.appending(path: "Boegen")))
        await store.load(object["date"] as? String)
        await store.refresh()
        let sheet = try XCTUnwrap(store.sheet(.plan))
        XCTAssertEqual(store.draft(for: sheet)?.answers[block]?.value.text, "Die Karte")
        let open = try XCTUnwrap(store.day?.inbox?.first { $0.id == "b" })
        await store.move(open, to: .task)
        XCTAssertEqual(store.day?.inbox?.first { $0.id == "b" }?.place, .task)
        store.stop()
    }

    @MainActor
    func testCaptureWithoutChoiceIsSortedByTheServer() async throws {
        let transport = FakeTransport { _ in (200, json(#"{"ok":true,"message":"Angekommen"}"#)) }
        let context = makeContext(transport, directory: try temporaryDirectory())
        let store = CaptureStore(context: context, retryInterval: 3600)
        store.standard = .auto
        var sorted = 0
        store.onSorting = { sorted += 1 }
        store.text = "Fenster putzen"
        XCTAssertEqual(store.place, .auto)
        await store.submit()
        store.text = "! Fenster putzen"
        XCTAssertEqual(store.place, .task)
        await store.submit()
        store.text = "> https://example.com/a"
        await store.submit()
        XCTAssertEqual(transport.requests.map { $0.url?.path() }, ["/aktion/eingang", "/aktion/erfassen", "/aktion/erfassen"])
        XCTAssertEqual(sorted, 1)
        store.stop()
    }

    @MainActor
    func testSpokenTextIsHeldThenSentOnceToChosenPlace() async throws {
        let transport = FakeTransport { _ in (200, json(#"{"ok":true,"message":"Steht in der Tagesnotiz","undo":{"action":"/aktion/blatt/erlebtes/zurueck","fields":{"cid":"r1"}}}"#)) }
        let context = makeContext(transport, directory: try temporaryDirectory())
        let store = CaptureStore(context: context, retryInterval: 3600, holdTime: 3600)
        let created = Date(timeIntervalSince1970: 1_791_999_000)
        XCTAssertTrue(store.take("Spaziergang im Schnee", id: "r1", created: created))
        XCTAssertTrue(store.take("Spaziergang im Schnee", id: "r1", created: created))
        await store.flush()
        XCTAssertTrue(transport.requests.isEmpty, "Bedenkzeit läuft")
        store.move(try XCTUnwrap(store.held.first), to: .task)
        XCTAssertEqual(store.held.first?.text, "! Spaziergang im Schnee")
        store.move(try XCTUnwrap(store.held.first), to: .moment)
        await store.releaseNow()
        XCTAssertEqual(transport.requests.count, 1)
        let request = try XCTUnwrap(transport.requests.first)
        XCTAssertEqual(path(of: request), "/aktion/blatt/erlebtes")
        XCTAssertEqual(formFields(request), ["text": "Spaziergang im Schnee", "cid": "r1", "zeit": created.formatted(.iso8601)])
        XCTAssertTrue(store.entries.isEmpty)
        store.stop()
    }

    @MainActor
    final class FakeEngine: DictationEngine {
        var result: Result<String, Error> = .success("Hallo")
        func start(recordingTo file: URL) async throws { try Data("ton".utf8).write(to: file) }
        func stop() {}
        func transcribe(_ file: URL) async throws -> String {
            XCTAssertTrue(FileManager.default.fileExists(atPath: file.path()))
            return try result.get()
        }
    }

    @MainActor
    func testRecordingIsDeletedOnlyAfterTextIsStored() async throws {
        let directory = try temporaryDirectory()
        let engine = FakeEngine()
        let store = DictationStore(engine: engine, directory: directory)
        store.deliver = { _, _ in false }
        await store.toggle()
        XCTAssertNotNil(store.recording)
        #if canImport(Darwin)
        XCTAssertEqual(try directory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        #endif
        await store.toggle()
        let kept = try XCTUnwrap(store.pending.first)
        XCTAssertTrue(FileManager.default.fileExists(atPath: store.file(kept).path()))

        // Nach einem Neustart noch da; jetzt klappt das Ablegen.
        let again = DictationStore(engine: engine, directory: directory)
        var delivered: [String] = []
        again.deliver = { item, text in delivered.append("\(item.id) \(text)"); return true }
        await again.retry(try XCTUnwrap(again.pending.first))
        XCTAssertEqual(delivered, ["\(kept.id) Hallo"])
        XCTAssertTrue(again.pending.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.file(kept).path()))
    }

    @MainActor
    func testEmptyTranscriptKeepsRecording() async throws {
        let engine = FakeEngine()
        engine.result = .success("  ")
        let store = DictationStore(engine: engine, directory: try temporaryDirectory())
        store.deliver = { _, _ in XCTFail("leerer Text wird nicht abgelegt"); return true }
        await store.toggle(draftID: "d", blockID: "b")
        XCTAssertTrue(store.isRecording(block: "b"))
        await store.toggle()
        XCTAssertEqual(store.pending.first?.error, "Nichts verstanden.")
    }

    /// Von der Uhr: abgelegt ohne laufende App, auch zwei kurz nacheinander, mit Rückmeldung.
    @MainActor
    func testWatchRecordingsBecomeText() async throws {
        let directory = try temporaryDirectory()
        func deposit(_ id: String) throws {
            let source = directory.appending(path: "eingang-\(id)")
            try Data("ton".utf8).write(to: source)
            try DictationStore.deposit(source, id: id, created: Date(timeIntervalSince1970: 10), in: directory.appending(path: "Aufnahmen"))
        }
        try deposit("u1")
        let engine = SlowEngine()
        let store = DictationStore(engine: engine, directory: directory.appending(path: "Aufnahmen"))
        store.deliver = { item, _ in item.fromWatch == true }
        var results: [String] = []
        store.onResult = { item, text in results.append("\(item.id) \(text ?? item.error ?? "")") }
        let first = Task { await store.resume() }
        await waitUntil { store.transcribing == "u1" }
        try deposit("u2")
        await store.resume()
        await first.value
        XCTAssertEqual(results, ["u1 Hallo", "u2 Hallo"])
        XCTAssertTrue(store.pending.isEmpty)

        engine.text = ""
        try deposit("u3")
        await store.resume()
        XCTAssertEqual(results.last, "u3 Nichts verstanden.")
        XCTAssertEqual(store.pending.map(\.id), ["u3"])
    }

    @MainActor
    final class SlowEngine: DictationEngine {
        var text = "Hallo"
        func start(recordingTo file: URL) async throws {}
        func stop() {}
        func transcribe(_ file: URL) async throws -> String {
            try await Task.sleep(for: .milliseconds(30))
            return text
        }
    }

    @MainActor
    func testWatchTextGoesOutAtOnceAndIgnoresTheField() async throws {
        let transport = FakeTransport { _ in (200, json(#"{"ok":true,"message":"Angekommen"}"#)) }
        let store = CaptureStore(context: makeContext(transport, directory: try temporaryDirectory()))
        store.standard = .auto
        store.place = .moment
        let created = Date(timeIntervalSince1970: 10)
        XCTAssertTrue(store.receive("Milch kaufen", id: "u1", created: created))
        XCTAssertTrue(store.held.isEmpty)
        transport.hold = true
        let running = Task { await store.flush() }
        await waitUntil { transport.heldCount == 1 }
        XCTAssertTrue(store.receive("Brot auch", id: "u2", created: created))
        transport.hold = false
        let late = Task { await store.flushAll() }
        await Task.yield()
        transport.release()
        await running.value
        await late.value
        XCTAssertEqual(transport.requests.map { path(of: $0) }, ["/aktion/eingang", "/aktion/eingang"])
        XCTAssertEqual(transport.requests.map { formFields($0)["cid"] }, ["u1", "u2"])
        XCTAssertTrue(store.entries.isEmpty)
        store.stop()
    }
}
