import Foundation
import Observation

/// Entscheidung im Eingang (`ziel` bei `/aktion/lesen/sortieren`): „← Weg“, „↓ Stapel“,
/// „Jetzt lesen →“.
public enum InboxDecision: String, Sendable {
    case weg
    case stapel
    case lesen
}

/// Eingang: eine Karte nach der anderen sichten, Adressen und PDFs speichern (auch für
/// „Hinzufügen“).
///
/// Eine Entscheidung nimmt die Karte sofort weg und zeigt die nächste aus dem Vorrat (`next`,
/// Zähler und „Rückgängig“ stimmen gleich). Gesendet wird danach, eine Entscheidung nach der
/// anderen; ist alles gesendet, lädt der Eingang neu und füllt den Vorrat auf. Lehnt der Server
/// ab oder fehlt das Netz, kommen die betroffene Karte und alle noch nicht gesendeten in ihrer
/// Reihenfolge zurück. Bei „Jetzt lesen“ öffnet die Oberfläche die Leseansicht der Karte gleich
/// selbst.
@MainActor
@Observable
public final class InboxStore {
    /// Gruppenfilter (ID oder `ohne`), nil = alle.
    public private(set) var group: String?
    /// Entscheidungen, die noch nicht beim Server angekommen sind.
    public private(set) var pendingCount = 0
    public private(set) var isSaving = false
    public private(set) var isUploading = false
    /// Erfassungs-ID der Adresse; bleibt bis zum Erfolg gleich, damit ein zweiter Versuch nichts
    /// doppelt speichert.
    public private(set) var saveCID = UUID().uuidString.lowercased()
    public private(set) var uploadCID = UUID().uuidString.lowercased()

    /// Höchstgröße einer PDF (`MAX_PDF` in src/lesen/pdf.js).
    nonisolated public static let maxPDFBytes = 20 * 1024 * 1024

    /// Eine Entscheidung auf dem Weg zum Server, mit dem, was sie beim Zurücknehmen braucht.
    private struct Outgoing {
        let card: InboxCard
        let path: String
        let fields: [String: String]
        /// Meldung nach dem Senden (nur „Im Vault ablegen“; Weg, Stapel und Lesen zeigt die Karte).
        let announce: Bool
        /// Stand vor der Entscheidung: letzte Entscheidung von heute, ihr Rückgängig, „Ablegen“.
        let last: ReadingDocRef?
        let undo: UndoAction?
        let vault: Bool
        let done: CheckedContinuation<Bool, Never>
    }

    private let remote: RemoteModel<ReadingInboxModel>
    private let context: CockpitContext
    private var actions: ReadingActions { ReadingActions(context: context) }
    @ObservationIgnored private var outgoing: [Outgoing] = []
    @ObservationIgnored private var isSending = false
    /// Karte, die nach der letzten Entscheidung oben liegt; ein Neuladen lässt sie dort.
    @ObservationIgnored private var expectedTop: String?
    /// Läuft gerade ein Rückgängig (die Knöpfe warten so lange).
    public private(set) var isUndoing = false

    public init(context: CockpitContext) {
        self.context = context
        remote = RemoteModel(context: context, path: "api/lesen/eingang")
    }

    public var model: ReadingInboxModel? { remote.model }
    public var state: LoadState { remote.state }
    /// Oberste Karte, nil = „Eingang leer“ (oder die nächste lädt, siehe `isLoadingNext`).
    public var card: InboxCard? { remote.model?.doc }
    /// Karten unter der obersten, in ihrer Reihenfolge.
    public var upcoming: [InboxCard] { remote.model?.next ?? [] }
    /// Eine Entscheidung ist noch unterwegs.
    public var isDeciding: Bool { pendingCount > 0 }
    /// Keine Karte da, aber der Eingang ist nicht leer: Die nächste kommt mit dem Neuladen.
    public var isLoadingNext: Bool {
        guard let model = remote.model, model.doc == nil else { return false }
        return model.left > 0 && (isDeciding || state.isRefreshing)
    }

    // MARK: Laden

    /// Zeigt sofort den gespeicherten Stand der Gruppe und lädt dann neu.
    public func load(group: String? = nil) async {
        self.group = group
        remote.select(key: Self.cacheKey(group), query: CockpitAPI.groupQuery(group)) { model in
            model.filter.gruppe == group
        }
        await refresh()
    }

    /// Lädt neu. Entscheidungen, die noch unterwegs sind, bleiben entschieden; die Karte, die
    /// gerade oben liegt, bleibt oben, solange der Server sie noch im Vorrat führt.
    public func refresh() async {
        await remote.refresh()
        reapplyOutgoing()
    }

    static func cacheKey(_ group: String?) -> String {
        "lesen/eingang/\(group ?? "alle")"
    }

    // MARK: Sichten

    /// Weg, Stapel oder Jetzt lesen für die oberste Karte.
    @discardableResult
    public func decide(_ decision: InboxDecision) async -> Bool {
        await advance(ReadingAction.sort, ["ziel": decision.rawValue], announce: false)
    }

    /// „Im Vault ablegen“ (A): Notiz mit Volltext, ungelesen; Rückgängig legt zurück.
    @discardableResult
    public func file() async -> Bool {
        guard let model, let card = model.doc, model.canFile(card) else { return false }
        return await advance(ReadingAction.file, [:], announce: true)
    }

    /// Karte sofort weg, die nächste aus dem Vorrat nach oben, dann in die Warteschlange zum
    /// Senden. Liefert, ob der Server die Entscheidung angenommen hat.
    private func advance(_ path: String, _ extra: [String: String], announce: Bool) async -> Bool {
        guard var model = remote.model, let card = model.doc, !isUndoing else { return false }
        let before = (last: model.today.last, undo: model.undo, vault: model.vault)
        var queue = model.next
        model.doc = queue.isEmpty ? nil : queue.removeFirst()
        model.next = queue
        model.left = max(0, model.left - 1)
        model.more = model.left > 1
        model.today.seen += 1
        model.today.last = ReadingDocRef(id: card.id, title: card.doc.title, url: card.doc.url)
        model.undo = UndoAction(action: ReadingAction.sort, fields: ["id": card.id, "ziel": "eingang"])
        model.vault = model.doc.map { model.canFile($0) } ?? false
        remote.model = model
        expectedTop = model.doc?.id
        pendingCount += 1
        context.toasts.signal(.selection)
        return await withCheckedContinuation { done in
            outgoing.append(Outgoing(card: card, path: path, fields: extra.merging(["id": card.id]) { a, _ in a }, announce: announce, last: before.last, undo: before.undo, vault: before.vault, done: done))
            if !isSending {
                Task { await self.pump() }
            }
        }
    }

    /// Sendet die Warteschlange der Reihe nach. Scheitert eine Entscheidung, kommen sie und alle
    /// folgenden zurück; ist alles gesendet, lädt der Eingang neu.
    private func pump() async {
        guard !isSending else { return }
        isSending = true
        defer { isSending = false }
        while let item = outgoing.first {
            let filter = remote.model?.filter
            do {
                let response = try await actions.send(item.path, item.fields)
                outgoing.removeFirst()
                pendingCount = outgoing.count
                if item.announce {
                    actions.show(response) { [weak self] undo in
                        Task { await self?.replay(undo) }
                    }
                }
                if outgoing.isEmpty {
                    // Alles angekommen: Zähler, Rückgängig und Vorrat vom Server holen. Was
                    // während des Ladens entschieden wird, bleibt entschieden (`refresh`).
                    await refresh()
                }
                item.done.resume(returning: true)
            } catch {
                let failed = outgoing
                outgoing = []
                pendingCount = 0
                // Nur zurück, wenn niemand inzwischen eine andere Gruppe gewählt hat.
                if remote.model?.filter == filter { restore(failed) }
                context.report(error)
                for item in failed { item.done.resume(returning: false) }
                return
            }
        }
    }

    /// Legt abgelehnte und noch nicht gesendete Karten in ihrer Reihenfolge wieder obenauf.
    private func restore(_ items: [Outgoing]) {
        guard var model = remote.model, let first = items.first else { return }
        var cards = items.map(\.card)
        if let current = model.doc { cards.append(current) }
        cards.append(contentsOf: model.next)
        model.doc = cards.first
        model.next = Array(cards.dropFirst())
        model.left += items.count
        model.more = model.left > 1
        model.today.seen = max(0, model.today.seen - items.count)
        model.today.last = first.last
        model.undo = first.undo
        model.vault = first.vault
        remote.model = model
    }

    /// Nach einem Neuladen: Was noch unterwegs ist, bleibt aus dem Stapel, und die Karte, die
    /// seit der letzten Entscheidung oben liegt, bleibt oben.
    private func reapplyOutgoing() {
        guard !outgoing.isEmpty, var model = remote.model else { return }
        let shown = expectedTop
        let sent = Set(outgoing.map(\.card.id))
        var cards = ([model.doc].compactMap { $0 } + model.next)
        let total = cards.count
        cards.removeAll { sent.contains($0.id) }
        let removed = total - cards.count
        if let shown, let index = cards.firstIndex(where: { $0.id == shown }), index > 0 {
            cards.insert(cards.remove(at: index), at: 0)
        }
        model.doc = cards.first
        model.next = Array(cards.dropFirst())
        model.left = max(0, model.left - removed)
        model.more = model.left > 1
        model.today.seen += removed
        if let latest = outgoing.last?.card {
            model.today.last = ReadingDocRef(id: latest.id, title: latest.doc.title, url: latest.doc.url)
            model.undo = UndoAction(action: ReadingAction.sort, fields: ["id": latest.id, "ziel": "eingang"])
        }
        model.vault = model.doc.map { model.canFile($0) } ?? false
        remote.model = model
    }

    /// Wartet, bis alle Entscheidungen beim Server sind (oder zurückgekommen).
    private func settle() async {
        while isSending || !outgoing.isEmpty {
            await Task.yield()
            try? await Task.sleep(nanoseconds: 20_000_000)
        }
    }

    /// „↶ Rückgängig“ (Z): die letzte Entscheidung von heute zurück in den Eingang.
    @discardableResult
    public func undoLast() async -> Bool {
        guard model?.undo != nil, !isUndoing else { return false }
        isUndoing = true
        defer { isUndoing = false }
        // Erst muss die Entscheidung beim Server sein, die zurückgenommen wird.
        await settle()
        guard let undo = model?.undo else { return false }
        return await replay(undo)
    }

    /// Spielt ein Rückgängig ab und lädt neu.
    @discardableResult
    public func replay(_ undo: UndoAction) async -> Bool {
        guard await actions.run(undo.action, undo.fields) != nil else { return false }
        await refresh()
        return true
    }

    // MARK: Speichern

    /// „Adresse speichern“: legt die Adresse in den Lesestapel (`/aktion/lesen/speichern`).
    /// Liefert das gespeicherte Dokument; landet es im Eingang, lädt die Karte neu.
    @discardableResult
    public func save(url: String) async -> ReadingActionDoc? {
        let url = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !url.isEmpty else {
            context.toasts.signal(.error)
            context.toasts.error("Bitte eine Adresse eingeben")
            return nil
        }
        guard !isSaving else { return nil }
        isSaving = true
        defer { isSaving = false }
        guard let response = await actions.run(ReadingAction.save, ["url": url, "cid": saveCID]) else { return nil }
        saveCID = UUID().uuidString.lowercased()
        context.toasts.signal(.success)
        if response.doc?.status == .inbox { await refresh() }
        return response.doc
    }

    /// PDF hochladen (höchstens 20 MB; nur der Text wird gespeichert).
    @discardableResult
    public func uploadPDF(_ data: Data, filename: String) async -> ReadingActionDoc? {
        guard !data.isEmpty else {
            context.toasts.signal(.error)
            context.toasts.error("Bitte eine PDF-Datei auswählen")
            return nil
        }
        guard data.count <= Self.maxPDFBytes else {
            context.toasts.signal(.error)
            context.toasts.error("Die Datei ist zu groß (höchstens 20 MB).")
            return nil
        }
        guard !isUploading else { return nil }
        isUploading = true
        defer { isUploading = false }
        do {
            let file = UploadFile(filename: filename.isEmpty ? "dokument.pdf" : filename, data: data)
            let response = try await context.api.upload(ReadingAction.pdf, fields: ["cid": uploadCID], file: file, as: ReadingActionResponse.self)
            uploadCID = UUID().uuidString.lowercased()
            context.toasts.signal(.success)
            context.toasts.show(response.message)
            if response.doc?.status == .inbox { await refresh() }
            return response.doc
        } catch {
            context.report(error)
            return nil
        }
    }
}

/// Stapel: Zeitfenster, Sortierung, Gruppe und „Im Vault ablegen“.
@MainActor
@Observable
public final class StackStore {
    public private(set) var query = StackQuery()
    /// Dokumente (IDs), an denen gerade eine Aktion läuft.
    public private(set) var busy: Set<String> = []

    private let remote: RemoteModel<ReadingStackModel>
    private let context: CockpitContext
    private var actions: ReadingActions { ReadingActions(context: context) }

    public init(context: CockpitContext) {
        self.context = context
        remote = RemoteModel(context: context, path: "api/lesen/stapel")
    }

    public var model: ReadingStackModel? { remote.model }
    public var state: LoadState { remote.state }

    // MARK: Laden

    /// Zeigt sofort den gespeicherten Stand der Auswahl und lädt dann neu.
    public func load(_ query: StackQuery = StackQuery()) async {
        self.query = query
        remote.select(key: Self.cacheKey(query), query: CockpitAPI.stackQuery(query)) { model in
            model.zeit == query.zeit && model.filter.gruppe == query.group
        }
        await refresh()
    }

    public func refresh() async {
        await remote.refresh()
    }

    /// Zeitfenster-Chip („Alle“ = nil).
    public func setZeit(_ zeit: Int?) async {
        var next = query
        next.zeit = zeit
        await load(next)
    }

    /// Sortier-Chip (nur ohne Zeitfenster sichtbar).
    public func setSort(_ sort: String) async {
        var next = query
        next.sort = sort
        await load(next)
    }

    /// Gruppen-Chip (ID, `ohne` oder nil für alle).
    public func setGroup(_ group: String?) async {
        var next = query
        next.group = group
        await load(next)
    }

    static func cacheKey(_ query: StackQuery) -> String {
        "lesen/stapel/\(query.zeit.map(String.init) ?? "alle")/\(query.sort ?? "-")/\(query.group ?? "alle")"
    }

    /// Legt die Leseansichten der ersten `limit` Texte der Liste in den Zwischenspeicher (wie die
    /// Offline-Liste im Web: die nächsten 30 Texte in „Passt jetzt“), damit sie ohne Netz
    /// aufgehen. Gespeicherte, die jünger als `maxAge` sind, bleiben. Ohne Netz hört es auf.
    /// Liefert die Zahl der neu geladenen.
    @discardableResult
    public func prefetchDocs(limit: Int = 30, maxAge: TimeInterval = 24 * 3600) async -> Int {
        guard let items = model?.items.prefix(limit) else { return 0 }
        var loaded = 0
        for item in items {
            let key = ReaderStore.cacheKey(item.id)
            if let saved = context.snapshots.load(key), context.now().timeIntervalSince(saved.savedAt) < maxAge { continue }
            do {
                _ = try await context.fetch(ReadingDocModel.self, path: "api/lesen/doc", query: CockpitAPI.docQuery(item.id), key: key)
                loaded += 1
            } catch let error as CockpitError where error.isOffline || error.isUnauthorized {
                break
            } catch {
                // Ein Text, der nicht (mehr) geht, hält die anderen nicht auf.
                continue
            }
        }
        return loaded
    }

    // MARK: Ablegen

    /// „Im Vault ablegen“: sofort aus der Liste, mit Rückgängig; lädt danach neu.
    @discardableResult
    public func file(_ item: StackItem) async -> Bool {
        guard let before = remote.model, model?.vault == true, !busy.contains(item.id) else { return false }
        busy.insert(item.id)
        defer { busy.remove(item.id) }
        remote.model?.items.removeAll { $0.id == item.id }
        remote.model?.count = max(0, before.count - 1)
        do {
            let response = try await actions.send(ReadingAction.file, ["id": item.id])
            context.toasts.signal(.success)
            actions.show(response) { [weak self] undo in
                Task { await self?.replay(undo) }
            }
            await refresh()
            return true
        } catch {
            if remote.model?.zeit == before.zeit, remote.model?.filter == before.filter { remote.model = before }
            context.report(error)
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
}
