import Foundation
import Observation

/// Leseansicht eines Dokuments: Text als Blöcke, Lesefortschritt und Entscheidungen nach dem Lesen.
///
/// Fortschritt, Status, „Fertig, weg“ und „In den Vault“ ändern die Ansicht sofort und gehen ohne
/// Netz in den `ReadingBuffer` (wie offline.js im Web).
///
/// Fortschritt: Die Oberfläche meldet beim Scrollen `scrolled(progress:firstVisibleBlock:)`;
/// gespeichert wird 1,5 s nach dem letzten Scrollen (nie weniger als schon gelesen) und sofort
/// mit `flushProgress()` (App im Hintergrund, Ansicht weg).
@MainActor
@Observable
public final class ReaderStore {
    public let docID: String
    /// Gelesener Anteil, nie weniger als beim Öffnen.
    public private(set) var progress: Double = 0
    /// Knöpfe (`fertig`, `vault`, `status`), an denen gerade eine Aktion läuft.
    public private(set) var busy: Set<String> = []

    private let remote: RemoteModel<ReadingDocModel>
    private let context: CockpitContext
    private let buffer: ReadingBuffer
    private let saveDelay: UInt64
    private var actions: ReadingActions { ReadingActions(context: context) }
    @ObservationIgnored private var saveTask: Task<Void, Never>?
    @ObservationIgnored private var dirty = false
    @ObservationIgnored private var anchor: Int?
    @ObservationIgnored private var listener: UUID?

    /// `saveDelay` in Sekunden (Tests verkürzen sie).
    public init(context: CockpitContext, docID: String, buffer: ReadingBuffer, saveDelay: TimeInterval = 1.5) {
        self.context = context
        self.docID = docID
        self.buffer = buffer
        self.saveDelay = UInt64(max(0, saveDelay) * 1_000_000_000)
        remote = RemoteModel(context: context, path: "api/lesen/doc")
        // Nachgesendetes aus dem Puffer: neu laden, damit der Stand des Servers steht.
        listener = buffer.addListener { [weak self] docs in
            guard let self, docs.contains(self.docID) else { return }
            Task { await self.refresh() }
        }
    }

    public var model: ReadingDocModel? { remote.model }
    public var state: LoadState { remote.state }

    /// „Diesen Artikel gibt es nicht (mehr).“ (404)
    public var isNotFound: Bool {
        if case .failed(404, _, _) = state.error { return true }
        return false
    }

    /// „noch 8 min“, „gelesen“ oder leer, mit dem Fortschritt dieser Sitzung.
    public var restLabel: String {
        guard let minutes = model?.doc.readingMinutes else { return "" }
        if progress >= 1 { return "gelesen" }
        guard minutes > 0 else { return "" }
        return "noch \(max(1, Int((Double(minutes) * (1 - progress)).rounded(.up)))) min"
    }

    // MARK: Laden

    /// Zeigt sofort den gespeicherten Stand und lädt dann neu.
    public func load() async {
        remote.select(key: Self.cacheKey(docID), query: CockpitAPI.docQuery(docID)) { [docID] model in
            model.doc.id == docID
        }
        didLoad()
        await refresh()
    }

    public func refresh() async {
        await remote.refresh()
        didLoad()
    }

    /// Hört auf den Puffer nicht mehr und speichert den Fortschritt (Ansicht geschlossen).
    public func stop() async {
        if let listener { buffer.removeListener(listener) }
        listener = nil
        await flushProgress()
    }

    static func cacheKey(_ id: String) -> String {
        "lesen/doc/\(id)"
    }

    private func didLoad() {
        guard let model = remote.model else { return }
        progress = max(progress, model.doc.progress)
    }

    // MARK: Fortschritt

    /// Beim Scrollen: Anteil bis zum unteren Bildrand (0…1) und Index des ersten sichtbaren
    /// Blocks (seine `start` wird die Lesestelle). Gespeichert wird 1,5 s nach dem letzten Aufruf.
    public func scrolled(progress value: Double, firstVisibleBlock index: Int?) {
        let anchor = index.flatMap { i in model?.blocks.indices.contains(i) == true ? model?.blocks[i].start : nil }
        scrolled(progress: value, anchor: anchor ?? self.anchor ?? 0)
    }

    /// Wie oben, mit der Lesestelle als Zeichen im Lesetext.
    public func scrolled(progress value: Double, anchor: Int) {
        progress = max(progress, min(1, max(0, value)))
        self.anchor = max(0, anchor)
        dirty = true
        saveTask?.cancel()
        let delay = saveDelay
        saveTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: delay)
            guard !Task.isCancelled else { return }
            await self?.saveProgress()
        }
    }

    /// Speichert sofort, was noch nicht gespeichert ist (App im Hintergrund, Ansicht weg).
    public func flushProgress() async {
        saveTask?.cancel()
        saveTask = nil
        await saveProgress()
    }

    private func saveProgress() async {
        guard dirty else { return }
        dirty = false
        // Zurückblättern senkt den Fortschritt nicht, verschiebt aber die Stelle zum Weiterlesen.
        let fields = ["id": docID, "fortschritt": Self.decimal(progress), "anker": String(anchor ?? 0)]
        remote.model?.doc.progress = progress
        if let anchor { remote.model?.doc.scrollAnchor = anchor }
        guard buffer.isOnline else {
            park(ReadingAction.progress, fields, quiet: true)
            return
        }
        do {
            _ = try await actions.send(ReadingAction.progress, fields)
        } catch let error as CockpitError where error.isOffline || error.isUnauthorized {
            park(ReadingAction.progress, fields, quiet: true)
        } catch {
            // Wie im Web: Ein abgelehnter Fortschritt ist keine Meldung wert.
        }
    }

    /// `0.42` → `"0.420"` (`toFixed(3)`), unabhängig von der Sprache des Geräts.
    nonisolated static func decimal(_ value: Double) -> String {
        let thousandths = Int((min(1, max(0, value)) * 1000).rounded())
        let fraction = thousandths % 1000
        return "\(thousandths / 1000).\(fraction < 10 ? "00" : fraction < 100 ? "0" : "")\(fraction)"
    }

    // MARK: Entscheidungen

    /// „Fertig, weg“ (E): gelesen, Status weg. Mit Rückgängig.
    @discardableResult
    public func finish() async -> Bool {
        await decide(ReadingAction.finish, ["id": docID], to: .gone, key: "fertig")
    }

    /// „In den Vault“ (V): Notiz mit Volltext, dann archiviert. Mit `wiki` (Standard) entwirft
    /// der Server danach einen Ingest fürs Wiki; ohne ist es „Nur in den Vault“ wie unter „Weiter“.
    @discardableResult
    public func moveToVault(wiki: Bool = true) async -> Bool {
        var fields = ["id": docID, "volltext": "1"]
        if wiki { fields["wiki"] = "1" }
        return await decide(ReadingAction.vault, fields, to: .archive, key: "vault")
    }

    /// Status setzen, z. B. „Zurück auf den Stapel“ (`.stack`).
    @discardableResult
    public func setStatus(_ status: ReadingStatus) async -> Bool {
        await decide(ReadingAction.status, ["id": docID, "status": status.rawValue], to: status, key: "status")
    }

    private func decide(_ action: String, _ fields: [String: String], to status: ReadingStatus, key: String) async -> Bool {
        guard let before = model, !busy.contains(key) else { return false }
        busy.insert(key)
        defer { busy.remove(key) }
        remote.model?.doc.status = status
        remote.model?.decisions = ReaderDecisions.of(status: status, vault: before.vault)
        context.toasts.signal(.success)
        switch await deliver(action, fields) {
        case .sent(let response):
            // Stark gehalten: „Fertig, weg“ schließt die Leseansicht, das Rückgängig im Toast muss trotzdem laufen.
            actions.show(response) { undo in
                Task { await self.replay(undo) }
            }
            await refresh()
            return true
        case .parked:
            return true
        case .failed:
            remote.model?.doc.status = before.doc.status
            remote.model?.decisions = before.decisions
            return false
        }
    }

    /// Spielt ein Rückgängig ab und lädt neu.
    @discardableResult
    public func replay(_ undo: UndoAction) async -> Bool {
        guard await actions.run(undo.action, undo.fields) != nil else { return false }
        await refresh()
        return true
    }

    // MARK: Senden oder puffern

    private enum Outcome {
        case sent(ReadingActionResponse)
        case parked
        case failed
    }

    /// Sendet; Aktionen aus `ReadingAction.buffered` gehen ohne Netz (oder mit abgelaufener
    /// Anmeldung) in den Puffer. Fehler sind dann schon gemeldet.
    private func deliver(_ action: String, _ fields: [String: String]) async -> Outcome {
        let bufferable = ReadingAction.buffered[action] != nil
        if bufferable, !buffer.isOnline {
            return park(action, fields, quiet: false) ? .parked : .failed
        }
        do {
            return .sent(try await actions.send(action, fields))
        } catch let error as CockpitError where bufferable && (error.isOffline || error.isUnauthorized) {
            let parked = park(action, fields, quiet: false)
            if error.isUnauthorized { context.onUnauthorized() }
            return parked ? .parked : .failed
        } catch {
            context.report(error)
            return .failed
        }
    }

    @discardableResult
    private func park(_ action: String, _ fields: [String: String], quiet: Bool) -> Bool {
        let title = model?.doc.displayTitle ?? ""
        guard buffer.queue(action, fields: fields, docID: docID, title: title, quiet: quiet) else {
            if !quiet {
                context.toasts.signal(.error)
                context.toasts.error("Ohne Netz, und dieses Gerät kann gerade nichts zwischenspeichern. Nichts gespeichert.")
            }
            return false
        }
        if !quiet { context.toasts.show("\(ReadingAction.buffered[action] ?? "Eintrag") wartet auf Netz und geht automatisch raus.") }
        return true
    }
}
