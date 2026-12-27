import Foundation
import Observation

/// „Heute“ mit Tagesplanung und Tagesabschluss: zeigt sofort den letzten Stand, hält Entwürfe auf
/// dem Gerät und schickt Abgeschicktes nach, sobald Netz da ist.
@MainActor
@Observable
public final class SheetStore {
    /// Entwürfe nach `Draft.id`.
    public private(set) var drafts: [String: SheetDrafts.Draft] = [:]
    /// Bogen, der gerade erstellt wird.
    public private(set) var creating: SheetKind?
    /// Einträge, Vorschläge und Aufgaben, an denen gerade eine Aktion läuft.
    public private(set) var busy: Set<String> = []
    /// Eine Antwort ließ sich nicht auf dem Gerät speichern; die Oberfläche warnt.
    public private(set) var storageError: String?

    private let remote: RemoteModel<SheetDay>
    private let context: CockpitContext
    private let files: SheetDrafts
    private let pollInterval: Duration
    @ObservationIgnored private var polling: Task<Void, Never>?
    @ObservationIgnored private var sending = false

    public init(context: CockpitContext, drafts files: SheetDrafts, pollInterval: Duration = .seconds(2)) {
        self.context = context
        self.files = files
        self.pollInterval = pollInterval
        remote = RemoteModel(context: context, path: "api/blatt")
        drafts = Dictionary(files.all().map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    }

    public var day: SheetDay? { remote.model }
    public var state: LoadState { remote.state }
    /// Der Server hat den Tagesbogen ausgeschaltet (oder kennt ihn noch nicht).
    public var isOff: Bool {
        if case .failed(let status, _, _)? = state.error { return status == 503 || status == 404 }
        return false
    }

    // MARK: Laden

    /// Gezeigter Tag (`JJJJ-MM-TT`); nil folgt dem Kalender, auch über Mitternacht.
    public private(set) var selected: String?
    public var date: String { selected ?? todayString }
    public var isToday: Bool { date == todayString }
    @ObservationIgnored private var shown: String?

    private var todayString: String { CockpitFormat.dayString(context.now(), in: .current) }

    /// Zeigt den gespeicherten Stand des Tages und lädt ihn neu.
    public func load(_ date: String? = nil) async {
        selected = date == todayString ? nil : date
        await refresh()
    }

    /// Einen Tag weiter oder zurück; Bögen gibt es eine Woche in beide Richtungen.
    public func move(by days: Int) async {
        guard let next = neighbour(days) else { return }
        await load(next)
    }

    public func neighbour(_ days: Int) -> String? {
        guard let day = CockpitFormat.day(from: date, in: .current),
              let next = Calendar.current.date(byAdding: .day, value: days, to: day),
              let distance = Calendar.current.dateComponents([.day], from: Calendar.current.startOfDay(for: context.now()), to: next).day,
              abs(distance) <= 7
        else { return nil }
        return CockpitFormat.dayString(next, in: .current)
    }

    public func refresh() async {
        if shown != date {
            shown = date
            remote.select(key: "blatt/\(date)", query: [URLQueryItem(name: "datum", value: date), URLQueryItem(name: "arten", value: "2")]) { _ in false }
        }
        await send()
        await remote.refresh()
        settle()
        await takeAnswers()
        poll()
    }

    /// Der Tag, für den ein Bogen ohne Netz noch da ist: aus dem Entwurf, falls die Tagesansicht fehlt.
    public func sheet(_ kind: SheetKind) -> DaySheet? {
        day?.sheet(kind) ?? drafts.values.filter { $0.sheet.kind == kind && openingDay($0.sheet) == date }.max { $0.sheet.revision < $1.sheet.revision }?.sheet
    }

    /// Der Tag, an dem ein Bogen auf dem Blatt steht. Der Wochenrückblick gehört zum Montag danach.
    public func openingDay(_ sheet: DaySheet) -> String {
        // Große Rituale liegen unter dem Ende des Zeitraums, stehen aber auf dem heutigen Blatt.
        if sheet.kind.isRitual { return todayString }
        guard sheet.kind.isWeekly else { return sheet.date }
        let monday = CockpitFormat.day(from: sheet.date, in: .current).flatMap { Calendar.current.date(byAdding: .day, value: sheet.kind == .weekReview ? 7 : 0, to: $0) }
        guard let monday else { return sheet.date }
        // Innerhalb der Woche steht er auch auf dem gezeigten Tag.
        let days = (-1..<6).compactMap { Calendar.current.date(byAdding: .day, value: $0, to: monday) }.map { CockpitFormat.dayString($0, in: .current) }
        return days.contains(date) ? date : days[1]
    }

    /// Rituale auf dem Blatt: was ansteht, dazu Abgeschicktes, das noch auf Netz wartet oder abgelehnt
    /// wurde. Steht ein Ritual nicht mehr an, verschwindet es; angefangene Antworten bleiben auf dem
    /// Gerät und lassen sich übernehmen, wenn es wiederkommt.
    public var rituals: [SheetKind] {
        SheetKind.allCases.filter { kind in
            kind.isRitual && (day?.ritual(kind) != nil || (isToday && drafts.values.contains { $0.sheet.kind == kind && ($0.isSubmitted || $0.error != nil) }))
        }
    }

    /// Bestätigte Sendungen brauchen keinen Entwurf mehr.
    private func settle() {
        for draft in drafts.values where !draft.isSubmitted && draft.error == nil {
            guard let sheet = day?.sheet(draft.sheet.kind), sheet.id == draft.sheet.id, sheet.revision == draft.sheet.revision, sheet.state != .open else { continue }
            // Auf einem anderen Gerät abgeschickt: Eigene Antworten bleiben als „nicht angekommen“ lesbar.
            if draft.confirmedCount == 0 {
                drop(draft)
            } else {
                store(draft) { $0.error = "Dieser Bogen wurde schon auf einem anderen Gerät abgeschickt." }
            }
        }
    }

    /// Solange der Server arbeitet, kurz hintereinander nachsehen (höchstens drei Minuten).
    private func poll() {
        guard polling == nil, isWorking else { return }
        polling = Task { [weak self, pollInterval] in
            for _ in 0..<90 {
                try? await Task.sleep(for: pollInterval)
                guard !Task.isCancelled, let self, self.isWorking else { break }
                await self.remote.refresh()
                await self.takeAnswers()
            }
            self?.polling = nil
        }
    }

    private var isWorking: Bool {
        guard let day else { return false }
        return day.inbox?.contains { $0.state == .sorting } == true || SheetKind.allCases.contains { day.isBusy($0) || day.sheet($0)?.state == .working || day.sheet($0)?.interview?.refining != nil }
    }

    public func stop() {
        polling?.cancel()
        polling = nil
    }

    // MARK: Entwurf

    public func draft(for sheet: DaySheet) -> SheetDrafts.Draft? { drafts["\(sheet.id)-\(sheet.revision)"] }

    /// Antwort eines Bausteins: eigene, sonst eine schon auf dem Server gesicherte (Interview), sonst der unbestätigte Vorschlag.
    public func answer(_ block: SheetBlock, in sheet: DaySheet) -> SheetAnswer {
        draft(for: sheet)?.answers[block.id]
            ?? sheet.draft?[block.id].map { SheetAnswer(value: $0, confirmed: true) }
            ?? SheetAnswer(value: block.suggestion ?? SheetValue(), confirmed: false)
    }

    // MARK: Interview

    /// Abschnitt, der je Bogen gerade zu sehen ist; ohne eigene Wahl der erste noch offene.
    public private(set) var steps: [String: Int] = [:]
    /// Abschnitte, bei denen Ruben nicht auf Claudes Überarbeitung warten wollte (`Bogen-ID/Abschnitt`).
    public private(set) var skipped: Set<String> = []

    public func step(of sheet: DaySheet) -> Int {
        guard let interview = sheet.interview, !interview.steps.isEmpty else { return 0 }
        return Swift.min(steps[sheet.id] ?? interview.at, interview.steps.count - 1)
    }

    /// Claude überarbeitet den gezeigten Abschnitt noch, und Ruben wartet darauf.
    public func waitsForRefinement(_ sheet: DaySheet) -> Bool {
        let n = step(of: sheet)
        return sheet.interview?.refining == n && !skipped.contains("\(sheet.id)/\(n)")
    }

    public func skipRefinement(_ sheet: DaySheet) { skipped.insert("\(sheet.id)/\(step(of: sheet))") }

    public func back(_ sheet: DaySheet) {
        steps[sheet.id] = Swift.max(step(of: sheet) - 1, 0)
    }

    /// Sichert den gezeigten Abschnitt auf dem Server und geht weiter. Ohne Netz geht es trotzdem
    /// weiter: Die Antworten liegen im Entwurf und gehen mit dem Abschicken raus.
    public func next(_ sheet: DaySheet) async {
        let n = step(of: sheet)
        guard let interview = sheet.interview, n + 1 < interview.steps.count else { return }
        let ids = Set(interview.steps[n])
        // Eigene Worte gehen auch mit, wenn die Wahl daneben noch ein Vorschlag ist.
        let answers = (draft(for: sheet)?.answers ?? [:]).filter { ids.contains($0.key) && ($0.value.confirmed || $0.value.value.hasRemark) }
        steps[sheet.id] = n + 1
        let json = (try? JSONEncoder().encode(answers)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        do {
            let reply = try await context.api.action("/aktion/blatt/abschnitt", fields: ["id": sheet.id, "fassung": String(sheet.revision), "abschnitt": String(n), "antworten": json], as: SheetReply.self)
            show(reply.sheet)
        } catch let error as CockpitError where error.isUnauthorized {
            context.onUnauthorized()
        } catch {
            // Offline oder abgelehnt: Der Abschnitt bleibt, wie er vorbereitet war.
            return
        }
        poll()
    }

    /// Speichert sofort auf dem Gerät.
    public func set(_ value: SheetValue, confirmed: Bool = true, for block: SheetBlock, in sheet: DaySheet) {
        let draft = draft(for: sheet) ?? SheetDrafts.Draft(sheet: sheet, updatedAt: context.now())
        guard !draft.isSubmitted else { return }
        store(draft) { $0.answers[block.id] = SheetAnswer(value: value, confirmed: confirmed) }
    }

    /// Hängt Gesprochenes an das Textfeld eines Bausteins. `false`: Der Bogen ist schon weg.
    public func append(_ text: String, recording: String, toBlock blockID: String, draftID: String) -> Bool {
        guard let draft = drafts[draftID], !draft.isSubmitted, draft.error == nil else { return false }
        let old = draft.answers[blockID]?.value.text ?? ""
        store(draft) {
            guard $0.spoken?.contains(recording) != true else { return }
            $0.spoken = ($0.spoken ?? []).union([recording])
            $0.answers[blockID] = SheetAnswer(value: SheetValue(text: old.isEmpty ? text : "\(old)\n\(text)"), confirmed: true)
        }
        return storageError == nil
    }

    /// Legt den Entwurf an, damit eine Aufnahme ein Ziel hat, das einen Neustart übersteht.
    public func openDraft(for sheet: DaySheet) -> String {
        let draft = draft(for: sheet) ?? SheetDrafts.Draft(sheet: sheet, updatedAt: context.now())
        store(draft) { _ in }
        return draft.id
    }

    private func store(_ draft: SheetDrafts.Draft, _ change: (inout SheetDrafts.Draft) -> Void) {
        var next = draft
        change(&next)
        next.updatedAt = context.now()
        drafts[next.id] = next
        do {
            try files.save(next)
            storageError = nil
        } catch {
            storageError = "Die Antworten lassen sich gerade nicht auf dem Gerät sichern."
        }
    }

    public func drop(_ draft: SheetDrafts.Draft) {
        files.remove(draft)
        drafts[draft.id] = nil
    }

    /// Antworten zu einer Fassung, die es auf dem Server nicht mehr gibt (neu vorbereitet).
    public func outdated(_ kind: SheetKind) -> [SheetDrafts.Draft] {
        guard let current = day?.sheet(kind) else { return [] }
        return drafts.values.filter { $0.sheet.id == current.id && $0.sheet.revision != current.revision && $0.confirmedCount > 0 && !$0.isSubmitted }.sorted { $0.id < $1.id }
    }

    /// Übernimmt bestätigte Antworten einer alten Fassung in die neue: dort, wo ein Baustein mit
    /// demselben Zweck und derselben Art steht und noch nichts beantwortet ist. Optionen, die es nicht
    /// mehr gibt, fallen weg. Danach ist der alte Entwurf weg. Gibt zurück, wie viele übernommen wurden.
    @discardableResult
    public func adopt(_ old: SheetDrafts.Draft) -> Int {
        guard let current = day?.sheet(old.sheet.kind), current.id == old.sheet.id, current.revision != old.sheet.revision, current.state == .open else { return 0 }
        var taken = 0
        var used: Set<String> = []
        for block in old.sheet.blocks {
            guard let answer = old.answers[block.id], answer.confirmed,
                  let target = current.blocks.first(where: { $0.use == block.use && $0.kind == block.kind && !used.contains($0.id) && (block.use != "note" || $0.question == block.question) }),
                  !self.answer(target, in: current).confirmed
            else { continue }
            var value = answer.value
            if let option = value.option, target.option(option) == nil {
                guard value.text != nil else { continue }
                value.option = nil
            }
            if let options = value.options { value.options = options.filter { target.option($0) != nil } }
            used.insert(target.id)
            set(value, for: target, in: current)
            taken += 1
        }
        drop(old)
        return taken
    }

    /// Kurze Meldung unten, etwa nach dem Übernehmen.
    public func notify(_ text: String) { context.toasts.show(text) }

    /// Angefangene Bögen anderer Tage, etwa der Abschluss von gestern.
    public var unfinished: [SheetDrafts.Draft] {
        drafts.values.filter { !$0.isSubmitted && $0.error == nil && $0.confirmedCount > 0 && openingDay($0.sheet) != date }.sorted { $0.id < $1.id }
    }

    // MARK: Abschicken

    /// Abgeschickte Bögen, die noch auf Netz warten.
    public var waiting: [SheetDrafts.Draft] { drafts.values.filter(\.isSubmitted).sorted { $0.id < $1.id } }
    /// Abgelehnte Sendungen; die Antworten stehen noch im Entwurf.
    public var rejected: [SheetDrafts.Draft] { drafts.values.filter { $0.error != nil }.sorted { $0.id < $1.id } }

    /// Schickt den Bogen ab. Ohne Netz wartet er auf dem Gerät und geht von selbst raus.
    public func submit(_ sheet: DaySheet) async {
        let draft = draft(for: sheet) ?? SheetDrafts.Draft(sheet: sheet, updatedAt: context.now())
        store(draft) {
            $0.isSubmitted = true
            $0.error = nil
        }
        await send()
        if waiting.contains(where: { $0.id == draft.id }) {
            context.toasts.show("Der Bogen wartet auf Netz und geht automatisch raus.")
        } else if drafts[draft.id] == nil {
            context.toasts.signal(.success)
        }
        poll()
    }

    /// Sendet, was wartet.
    public func send() async {
        guard !sending else { return }
        sending = true
        defer { sending = false }
        for draft in waiting {
            do {
                let reply = try await context.api.action("/aktion/blatt/absenden", fields: Self.fields(draft), as: SheetReply.self)
                drop(draft)
                show(reply.sheet)
            } catch let error as CockpitError where error.isOffline || error.isUnauthorized {
                if error.isUnauthorized { context.onUnauthorized() }
                return
            } catch CockpitError.decoding {
                // Angekommen, aber die Antwort passt nicht zur App: nicht noch einmal fragen.
                drop(draft)
            } catch {
                if CockpitError.isCancellation(error) { return }
                store(draft) {
                    $0.isSubmitted = false
                    $0.error = CockpitError.from(error, action: true).message
                }
                context.toasts.signal(.error)
            }
        }
    }

    static func fields(_ draft: SheetDrafts.Draft) -> [String: String] {
        let answers = (try? JSONEncoder().encode(draft.answers)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        return ["id": draft.sheet.id, "fassung": String(draft.sheet.revision), "sendung": draft.sendID, "antworten": answers]
    }

    // MARK: Eingang

    /// Holt Antworten auf Fragen eines offenen Bogens in dessen Entwurf. Dort bleiben sie änderbar.
    private func takeAnswers() async {
        for item in day?.inbox ?? [] where item.state == .answer {
            guard let answer = item.answer,
                  let sheet = SheetKind.allCases.compactMap({ day?.sheet($0) }).first(where: { $0.id == answer.sheet && $0.state == .open }),
                  sheet.blocks.contains(where: { $0.id == answer.block }),
                  append(item.text, recording: item.id, toBlock: answer.block, draftID: openDraft(for: sheet))
            else { continue }
            await change(item, "uebernommen", quiet: true)
        }
    }

    /// Lenkt einen Eintrag um; der Server nimmt ihn am alten Ziel zurück.
    public func move(_ item: InboxItem, to place: CapturePlace) async {
        await change(item, "umlenken", ["ziel": place.rawValue])
    }

    public func remove(_ item: InboxItem) async { await change(item, "zuruecknehmen") }

    private func change(_ item: InboxItem, _ action: String, _ fields: [String: String] = [:], quiet: Bool = false) async {
        guard busy.insert(item.id).inserted else { return }
        defer { busy.remove(item.id) }
        do {
            let reply = try await context.api.action("/aktion/eingang/\(action)", fields: fields.merging(["id": item.id]) { $1 }, as: InboxReply.self)
            if let i = remote.model?.inbox?.firstIndex(where: { $0.id == item.id }) {
                if reply.item.state == .removed { remote.model?.inbox?.remove(at: i) } else { remote.model?.inbox?[i] = reply.item }
            }
            // Das neue Ziel steht schon in der Zeile.
            if !quiet { context.toasts.signal(reply.item.error == nil ? .success : .error) }
        } catch {
            if !quiet { context.report(error) }
        }
    }

    // MARK: Aktionen

    /// Der Bogen entsteht gerade, hier angestoßen oder von selbst auf dem Server.
    public func isPreparing(_ kind: SheetKind) -> Bool {
        creating == kind || (day?.isBusy(kind) == true && day?.sheet(kind) == nil)
    }

    /// Lässt einen Bogen erstellen; `renew` ersetzt den vorhandenen.
    public func create(_ kind: SheetKind, free: Bool? = nil, renew: Bool = false) async -> DaySheet? {
        guard creating == nil else { return nil }
        creating = kind
        defer { creating = nil }
        var fields = ["datum": date, "art": kind.rawValue, "neu": renew ? "1" : "0"]
        if let free { fields["frei"] = free ? "1" : "0" }
        guard let sheet = await run("erstellen", fields, busy: "create") else {
            // Dauert es länger als die Anfrage, arbeitet der Server weiter (`busy`).
            await remote.refresh()
            poll()
            return nil
        }
        if free != nil { await remote.refresh() }
        return sheet
    }

    public func undo(_ entry: SheetEntry, in sheet: DaySheet) async {
        if await run("zuruecknehmen", ["id": sheet.id, "eintrag": entry.id], busy: entry.id) != nil { await remote.refresh() }
    }

    public func retry(_ sheet: DaySheet) async {
        _ = await run("nochmal", ["id": sheet.id], busy: sheet.id)
        poll()
    }

    public func answerQuestion(_ text: String, in sheet: DaySheet) async {
        _ = await run("rueckfrage", ["id": sheet.id, "antwort": text], busy: sheet.id)
        poll()
    }

    public func accept(_ proposal: SheetEvaluation.Proposal, in sheet: DaySheet) async {
        _ = await run("aufgabe", ["id": sheet.id, "vorschlag": proposal.id], busy: proposal.id)
    }

    private func run(_ action: String, _ fields: [String: String], busy key: String) async -> DaySheet? {
        guard busy.insert(key).inserted else { return nil }
        defer { busy.remove(key) }
        do {
            let reply = try await context.api.action("/aktion/blatt/\(action)", fields: fields, as: SheetReply.self)
            show(reply.sheet)
            return reply.sheet
        } catch {
            context.report(error)
            return nil
        }
    }

    private func show(_ sheet: DaySheet) {
        remote.model?.show(sheet)
    }

    /// Kästchen: sofort sichtbar, bei Ablehnung zurück; „Rückgängig“ in der Meldung.
    public func toggle(_ task: SheetTask) async {
        guard busy.insert(task.id).inserted else { return }
        defer { busy.remove(task.id) }
        let next = task.isDone ? "open" : "done"
        setStatus(task.id, next)
        do {
            let response = try await context.api.action("/aktion/status", fields: ["id": task.id, "status": next, "prev": task.status])
            context.toasts.signal(.success)
            context.toasts.show(response.message, action: Toast.Action(label: "Rückgängig") { [weak self] in
                guard let self, let now = self.day.flatMap({ ($0.tasks + $0.done).first { $0.id == task.id } }) else { return }
                Task { await self.toggle(now) }
            })
        } catch {
            setStatus(task.id, task.status)
            context.report(error)
        }
    }

    private func setStatus(_ id: String, _ status: String) {
        if let i = remote.model?.tasks.firstIndex(where: { $0.id == id }) { remote.model?.tasks[i].status = status }
        if let i = remote.model?.done.firstIndex(where: { $0.id == id }) { remote.model?.done[i].status = status }
    }
}
