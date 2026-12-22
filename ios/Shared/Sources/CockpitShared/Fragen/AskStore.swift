import Foundation
import Observation

/// Start von „Fragen“, einer je Anmeldung: Skills, Gespräche und das Stellen einer Frage. Fragen
/// werden ohne Netz nicht gepuffert; der getippte Text bleibt in der Oberfläche stehen.
@MainActor
@Observable
public final class AskStore {
    public static let crystallize = "wiki-crystallize"

    /// Eine Frage ist unterwegs zum Server.
    public private(set) var isSending = false

    private let remote: RemoteModel<AskOverview>
    private let context: CockpitContext

    public init(context: CockpitContext) {
        self.context = context
        remote = RemoteModel(context: context, path: "api/fragen")
    }

    public var model: AskOverview? { remote.model }
    public var state: LoadState { remote.state }

    public func load() async {
        remote.select(key: "fragen", query: []) { _ in true }
        await refresh()
    }

    public func refresh() async {
        await remote.refresh()
    }

    /// Neue Frage oder mit `thread` eine Nachfrage; mit `skill` darf der Text leer sein. Liefert die
    /// ID des Gesprächs, nil bei einem Fehler (schon gemeldet).
    public func ask(_ text: String, web: Bool = false, skill: String? = nil, thread: String? = nil) async -> String? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !isSending, !text.isEmpty || skill != nil else { return nil }
        isSending = true
        defer { isSending = false }
        var fields = ["frage": text]
        if web { fields["internet"] = "1" }
        fields["skill"] = skill
        fields["id"] = thread
        do {
            let reply = try await context.api.action(AskAction.ask, fields: fields, as: AskReply.self)
            context.toasts.signal(.success)
            return reply.id
        } catch {
            context.report(error)
            return nil
        }
    }
}

/// Ein Gespräch: Antworten, Vorschläge prüfen und übernehmen, Notiz, Aufgaben, löschen.
@MainActor
@Observable
public final class AskThreadStore {
    /// Ein Vorschlag: Nummer der Antwort und des Bausteins.
    public struct ProposalID: Hashable, Sendable {
        let turn: Int
        let block: Int
    }

    public let id: String
    /// Eine Aktion läuft; bis sie fertig ist, sind die Knöpfe gesperrt.
    public private(set) var isActing = false
    /// Abgewählte Vorschläge. Alles andere ist vorausgewählt, auch was nach einem Neuladen dazukommt.
    private var deselected: Set<ProposalID> = []

    private let remote: RemoteModel<AskThreadReply>
    private let context: CockpitContext

    public init(context: CockpitContext, id: String) {
        self.context = context
        self.id = id
        remote = RemoteModel(context: context, path: "api/fragen")
    }

    public var thread: AskThread? { remote.model?.thread }
    public var state: LoadState { remote.state }

    /// Gelöscht oder nie dagewesen (404).
    public var isNotFound: Bool {
        if case .failed(404, _, _) = state.error { return true }
        return false
    }

    private var cacheKey: String { "fragen/\(id)" }

    // MARK: Laden

    public func load() async {
        remote.select(key: cacheKey, query: CockpitAPI.docQuery(id)) { _ in true }
        await refresh()
    }

    public func refresh() async {
        let wasBusy = thread?.busy == true
        await remote.refresh()
        if isNotFound { context.snapshots.remove(cacheKey) }
        if wasBusy, thread?.busy == false { context.toasts.signal(.success) }
    }

    // MARK: Vorschläge

    public func isSelected(turn: Int, block: Int) -> Bool {
        !deselected.contains(ProposalID(turn: turn, block: block))
    }

    public func toggle(turn: Int, block: Int) {
        context.toasts.signal(.selection)
        let id = ProposalID(turn: turn, block: block)
        if deselected.remove(id) == nil { deselected.insert(id) }
    }

    /// Offene, gewählte Vorschläge einer Antwort.
    public func selection(turn: Int) -> [Int] {
        guard let answer = answer(turn) else { return [] }
        return answer.proposals.filter { $0.proposal.isOpen && isSelected(turn: turn, block: $0.block) }.map(\.block)
    }

    /// „N übernehmen“: schreibt die gewählten Vorschläge in den Vault. Was scheitert, steht danach
    /// mit seinem Fehler am Vorschlag.
    @discardableResult
    public func apply(turn: Int) async -> Bool {
        let blocks = selection(turn: turn)
        guard let answer = answer(turn), !blocks.isEmpty else { return false }
        // Ältere Server nehmen nur einen Vorschlag je Anfrage.
        let steps = answer.open == nil ? blocks.map { ["block": String($0)] } : [["bloecke": blocks.map(String.init).joined(separator: ",")]]
        return await run(AskAction.apply, steps, turn: turn)
    }

    @discardableResult
    public func dismiss(turn: Int, block: Int) async -> Bool {
        await run(AskAction.dismiss, [["block": String(block)]], turn: turn)
    }

    // MARK: Aktionen

    /// „Erneut“ nach einem Fehler.
    @discardableResult
    public func retry(turn: Int) async -> Bool {
        await run(AskAction.retry, turn: turn)
    }

    @discardableResult
    public func saveNote(turn: Int) async -> Bool {
        await run(AskAction.saveNote, turn: turn)
    }

    /// Checkliste → Aufgaben in Zunder; der Server legt jede Zeile höchstens einmal an.
    @discardableResult
    public func makeTasks(turn: Int, block: Int) async -> Bool {
        await run(AskAction.makeTasks, [["block": String(block)]], turn: turn)
    }

    @discardableResult
    public func delete() async -> Bool {
        guard await run(AskAction.delete, reload: false) else { return false }
        context.snapshots.remove(cacheKey)
        return true
    }

    private func answer(_ turn: Int) -> AskAnswer? {
        guard let turns = thread?.turns, turns.indices.contains(turn), case .answer(let answer) = turns[turn] else { return nil }
        return answer
    }

    /// Sendet die Schritte nacheinander, hört beim ersten Fehler auf und lädt danach in jedem Fall
    /// neu: Auch ohne Antwort kann der Server schon geschrieben haben.
    private func run(_ path: String, _ steps: [[String: String]] = [[:]], turn: Int? = nil, reload: Bool = true) async -> Bool {
        guard !isActing else { return false }
        isActing = true
        defer { isActing = false }
        var ok = true
        for step in steps where ok {
            var fields = step
            fields["id"] = id
            fields["turn"] = turn.map(String.init)
            ok = await ReplyRunner(context: context).run(path, fields, as: MessageReply.self) != nil
        }
        if ok { context.toasts.signal(.success) }
        // `load` statt `refresh`: verwirft eine Abfrage, die vor der Aktion losging und erst danach ankommt.
        if reload { await load() }
        return ok
    }
}
