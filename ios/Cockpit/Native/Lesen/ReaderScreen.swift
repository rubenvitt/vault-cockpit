import CockpitShared
import SwiftUI
import UIKit

/// Was die Leseansicht von der Anmeldung braucht: Kontext (API, Meldungen, Links) und den einen
/// Puffer des Lesens (`ReadingBuffer`). Setzt, wer die Leseansicht zeigt, mit `.readerServices(_:)`.
struct ReaderServices {
    let context: CockpitContext
    let buffer: ReadingBuffer
    /// Ingest der Anmeldung (Abzeichen „Ingest bereit“, „wird entworfen…“).
    var ingest: IngestStore?
}

private struct ReaderServicesKey: EnvironmentKey {
    static var defaultValue: ReaderServices? { nil }
}

extension EnvironmentValues {
    var readerServices: ReaderServices? {
        get { self[ReaderServicesKey.self] }
        set { self[ReaderServicesKey.self] = newValue }
    }
}

extension View {
    /// Gibt Leseansichten darunter (auch im Stapel geöffnete) Kontext und Puffer der Anmeldung.
    func readerServices(_ services: ReaderServices?) -> some View {
        environment(\.readerServices, services)
    }
}

/// Hält den Store einer Leseansicht. Geht die Ansicht weg (zurück, neue Anmeldung), hört der
/// Store auf den Puffer nicht mehr und speichert den Fortschritt.
final class ReaderKeeper {
    let store: ReaderStore
    let images: ReaderImageLoader

    init(store: ReaderStore, images: ReaderImageLoader) {
        self.store = store
        self.images = images
    }

    deinit {
        let store = store
        Task { @MainActor in await store.stop() }
    }
}

/// Anderer Artikel aus der Leseansicht (Stapel, Link im Text).
struct ReaderLinkTarget: Hashable {
    let docID: String
    let resume: Bool
}

/// Leseansicht nativ (`/lesen/doc?id=…` im Web): Text mit Schriftgröße, Schriftart und
/// Hell/Dunkel, Fortschritt mit „noch n min“, die Entscheidungen nach dem Lesen, Stapel als Blatt.
/// Text lässt sich auswählen (Kopieren, Nachschlagen vom System).
///
/// Der Text läuft bis unter die Leisten (VCP-153): oben schweben nur Zurück und das Menü, unten
/// eine Glas-Leiste mit Fortschritt und Darstellung. Die Tableiste ist hier weg. Am Ende des
/// Texts wird die Leiste zu „Gelesen“.
///
/// Zeigt sofort den gespeicherten Stand und lädt dann neu; ohne Netz gehen Fortschritt und
/// Entscheidungen in den Puffer.
@MainActor
struct ReaderScreen: View {
    let docID: String
    /// An der gespeicherten Lesestelle öffnen (`#weiter`), sonst oben.
    let resume: Bool

    @Environment(\.readerServices) private var services
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.dismiss) private var dismiss
    @AppStorage(ReaderAppearance.levelKey) private var level = ReaderAppearance.defaultLevel
    @AppStorage(ReaderAppearance.sansKey) private var sans = false
    @AppStorage(ReaderAppearance.themeKey) private var theme = ReaderAppearance.defaultTheme

    @State private var keeper: ReaderKeeper?
    @State private var scrollRequest: ReaderScrollRequest?
    @State private var showsStack = false
    /// Läuft, wenn das Blatt zu ist (Seite öffnen).
    @State private var afterSheet: (@MainActor () -> Void)?
    @State private var next: ReaderLinkTarget?
    @State private var positioned = false
    @State private var decisionsClosed = false
    /// „Ingest entwerfen“ in dieser Sitzung getippt: Die Leiste „Wiki“ bleibt mit dem Stand stehen,
    /// und der fertige Entwurf öffnet sich einmal von selbst (`reviewOpened`).
    @State private var followsDraft = false
    @State private var reviewOpened = false
    /// Die Leseansicht ist zu sehen (nicht von einem Link oder der Prüfansicht verdeckt).
    @State private var onScreen = false
    /// In dieser Sitzung bis zum Ende gescrollt (dann „Fertig, weg“ und „Ingest entwerfen“ unten).
    /// Eigener Zustand statt `store.progress`, damit nicht jeder Fortschritt die Ansicht neu baut.
    @State private var reachedEnd = false
    /// Höhe der Leisten unten, damit der Text darüber zu Ende scrollen kann.
    @State private var bottomBarHeight: CGFloat = 0

    init(docID: String, resume: Bool = false) {
        self.docID = docID
        self.resume = resume
    }

    private var store: ReaderStore? { keeper?.store }

    var body: some View {
        Group {
            if let services {
                screen(services)
            } else {
                ContentUnavailableView("Leseansicht nicht bereit", systemImage: "book.closed", description: Text("Die Anmeldung fehlt. Bitte die App neu öffnen."))
            }
        }
        .background(Theme.bg)
        .navigationTitle(store?.model?.doc.site ?? "")
        .navigationBarTitleDisplayMode(.inline)
        // Beim Lesen stört die Tableiste; zurück führt der Knopf oben links.
        .toolbarVisibility(.hidden, for: .tabBar)
        .preferredColorScheme(ReaderAppearance.colorScheme(theme))
        // Auch neu, wenn die Anmeldung die Dienste erst später setzt.
        .task(id: "\(docID) \(services != nil)") { await start() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background, let store { Task { await store.flushProgress() } }
        }
        .onAppear {
            onScreen = true
            services?.ingest?.startPolling(ingestPollKey)
        }
        .onDisappear {
            onScreen = false
            services?.ingest?.stopPolling(ingestPollKey)
            if let store { Task { await store.flushProgress() } }
        }
        .navigationDestination(item: $next) { target in
            ReaderScreen(docID: target.docID, resume: target.resume)
                .readerServices(services)
        }
    }

    // MARK: Zustände

    @ViewBuilder
    private func screen(_ services: ReaderServices) -> some View {
        if let keeper {
            let store = keeper.store
            if store.isNotFound {
                ContentUnavailableView("Diesen Artikel gibt es nicht (mehr).", systemImage: "doc.questionmark")
                    .toasts(services.context.toasts)
            } else if let model = store.model {
                reader(keeper, model, services)
            } else if let error = store.state.error, !store.state.isRefreshing {
                LoadFailedView(title: "Artikel nicht geladen", error: error) {
                    Task { await store.refresh() }
                }
                .toasts(services.context.toasts)
            } else {
                ReaderSkeleton()
            }
        } else {
            ReaderSkeleton()
        }
    }

    // MARK: Lesen

    private func reader(_ keeper: ReaderKeeper, _ model: ReadingDocModel, _ services: ReaderServices) -> some View {
        let store = keeper.store
        return ReaderTextView(
            document: document(model),
            scrollRequest: scrollRequest,
            bottomBar: bottomBarHeight,
            images: keeper.images,
            actions: textActions(store, services)
        )
        // Der Text scrollt unter den schwebenden Leisten durch; die Ränder gleicht die Textansicht
        // selbst aus (`adjustedContentInset`).
        .ignoresSafeArea(.container, edges: [.top, .bottom])
        .overlay(alignment: .top) {
            LoadStatusView(state: store.state, hasModel: true)
                .padding(.horizontal, 16)
                .padding(.top, 4)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            bottomBar(store, model, services)
        }
        .toolbar { toolbarItems(store, model) }
        .sheet(isPresented: $showsStack, onDismiss: sheetDismissed) {
            ReaderStackSheet(store: store, sans: sans, onOpenDoc: { entry in
                after { next = ReaderLinkTarget(docID: entry.id, resume: entry.started) }
            }, onOpenPath: { path in
                after { openWebPath(path, services) }
            })
        }
        // Am Ende angekommen: ein kurzes „geschafft“.
        .sensoryFeedback(.success, trigger: reachedEnd) { _, reached in reached }
        .onAppear { positionIfNeeded(model) }
    }

    /// Was die Textansicht setzt; neu gesetzt wird nur, wenn sich davon etwas ändert.
    private func document(_ model: ReadingDocModel) -> ReaderDocument {
        let doc = model.doc
        return ReaderDocument(
            docID: docID,
            title: doc.displayTitle,
            meta: CockpitFormat.meta([doc.site, doc.author, doc.readingMinutes > 0 ? "\(doc.readingMinutes) min" : nil]),
            original: original(model),
            comments: comments(model),
            blocks: model.blocks,
            level: ReaderAppearance.clamp(level),
            sans: sans,
            typeSize: typeSize
        )
    }

    /// „Original“: nur Web-Adressen (PDFs haben keine).
    private func original(_ model: ReadingDocModel) -> URL? {
        guard let url = URL(string: model.doc.url), let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return nil }
        return url
    }

    /// „Kommentare“: Diskussion zum Feed-Eintrag, nur Web-Adressen.
    private func comments(_ model: ReadingDocModel) -> URL? {
        guard let raw = model.doc.commentsUrl, let url = URL(string: raw), let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return nil }
        return url
    }

    private func textActions(_ store: ReaderStore, _ services: ReaderServices) -> ReaderTextActions {
        ReaderTextActions(
            scrolled: { progress, block in
                if progress >= 1, !reachedEnd { reachedEnd = true }
                store.scrolled(progress: progress, firstVisibleBlock: block)
            },
            open: { url in open(url, services) }
        )
    }

    // MARK: Leiste unten

    /// Unten: Meldungen, dann „Wiki“ und „Gelesen“ am Ende des Texts, sonst die Leiste mit
    /// Fortschritt und Darstellung.
    private func bottomBar(_ store: ReaderStore, _ model: ReadingDocModel, _ services: ReaderServices) -> some View {
        let ingest = showsIngest(store, model)
        let deciding = showsDecisions(store, model)
        return VStack(spacing: 0) {
            ToastStack(center: services.context.toasts)
            if ingest {
                ReaderIngestBar(status: ingestStatus(store, model), follows: followsDraft, review: { openIngestReview() })
                    .transition(barTransition)
            }
            if deciding {
                ReaderDecisionBar(fertig: model.decisions.fertig, vault: model.vault, drafts: model.ingest != nil, busy: store.busy, onFinish: {
                    decide(store, close: true) { await $0.finish() }
                }, onVault: { wiki in
                    moveToVault(store, wiki: wiki)
                }, onClose: {
                    services.context.toasts.signal(.selection)
                    decisionsClosed = true
                })
                .transition(barTransition)
            }
            if !ingest, !deciding {
                ReaderControlBar(
                    store: store,
                    buffer: services.buffer,
                    toasts: services.context.toasts,
                    showsResume: model.anchor > 0 && model.weiter > 0 && model.doc.progress < 1,
                    level: $level,
                    sans: $sans,
                    theme: $theme,
                    onResume: {
                        services.context.toasts.signal(.selection)
                        scrollRequest = ReaderScrollRequest(offset: model.weiter, animated: !reduceMotion)
                    }
                )
                .transition(barTransition)
            }
        }
        .animation(reduceMotion ? .easeOut(duration: 0.15) : Motion.settle, value: barKey(store, model))
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { bottomBarHeight = $0 }
        .onChange(of: followsDraft ? ingestStatus(store, model) : nil) { _, status in
            openReviewWhenReady(status)
        }
    }

    /// Am Ende angekommen und noch nicht entschieden (Eingang oder Stapel).
    private func showsDecisions(_ store: ReaderStore, _ model: ReadingDocModel) -> Bool {
        guard !decisionsClosed, reachedEnd else { return false }
        let open = model.doc.status == .inbox || model.doc.status == .stack
        return open && (model.decisions.fertig || model.vault)
    }

    private func barKey(_ store: ReaderStore, _ model: ReadingDocModel) -> String {
        let ingest = showsIngest(store, model) ? "ingest-\(ingestStatus(store, model) ?? "-")" : ""
        return (showsDecisions(store, model) ? "entscheiden" : "") + ingest
    }

    // MARK: Ingest

    private var ingestPollKey: String { "leser-\(docID)" }

    /// Stand des Ingest-Entwurfs: was der `IngestStore` neuer weiß, sonst die Leseansicht.
    private func ingestStatus(_ store: ReaderStore, _ model: ReadingDocModel) -> String? {
        guard let ingest = services?.ingest else { return model.ingest?.status }
        return ingest.status(of: docID, fallback: model.ingest?.status, loadedAt: store.state.lastUpdated)
    }

    /// Am Ende angekommen: das Abzeichen des Ingests (wie `.lesen-decide` im Web), wenn es einen
    /// Entwurf gibt. Nach „Ingest entwerfen“ bleibt es stehen, bis der Entwurf geprüft ist.
    private func showsIngest(_ store: ReaderStore, _ model: ReadingDocModel) -> Bool {
        guard model.ingest != nil else { return false }
        guard followsDraft || (!decisionsClosed && reachedEnd) else { return false }
        return hasIngestItem(ingestStatus(store, model))
    }

    /// Nach „Ingest entwerfen“: Ist der Entwurf bereit, öffnet sich die Prüfansicht, einmal je Sitzung.
    private func openReviewWhenReady(_ status: String?) {
        // Verdeckt oder geschlossen: Dann meldet der `IngestStore` „Entwurf bereit“ mit „Prüfen“.
        guard followsDraft, onScreen, !reviewOpened, status == IngestStatus.ready else { return }
        reviewOpened = true
        openIngestReview()
    }

    /// Gibt es zum Stand des Entwurfs etwas zu zeigen (bereit, in Arbeit, Fehler, im Wiki)?
    private func hasIngestItem(_ status: String?) -> Bool {
        IngestStatus.isActive(status) || status == IngestStatus.applied
    }

    /// Einträge im Menü „Aktionen“: Prüfen, Fehler ansehen oder Stand.
    @ViewBuilder
    private func ingestMenuItems(_ status: String?) -> some View {
        if status == IngestStatus.ready {
            Button {
                openIngestReview()
            } label: {
                Label("Ingest prüfen", systemImage: "checklist")
            }
        } else if status == IngestStatus.failed {
            Button {
                openIngestReview()
            } label: {
                Label("Ingest-Fehler ansehen", systemImage: "exclamationmark.triangle")
            }
        } else if IngestStatus.isBusy(status) {
            Button {} label: {
                Label(status == IngestStatus.waiting ? "Wartet auf Claude …" : "Ingest wird entworfen …", systemImage: "hourglass")
            }
            .disabled(true)
        } else if status == IngestStatus.applied {
            Button {} label: {
                Label("Im Wiki", systemImage: "checkmark")
            }
            .disabled(true)
        }
    }

    /// Prüfansicht auf den Stapel des Lesens (über die App, wie ein Link auf `/lesen/ingest/doc`).
    private func openIngestReview() {
        guard let services else { return }
        services.context.toasts.signal(.selection)
        services.context.openPath(ReadingRoute.ingestReview(id: docID).webPath)
    }

    private var barTransition: AnyTransition {
        reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity)
    }

    // MARK: Werkzeuge

    /// Oben nur der Ladekreis und das Menü; die Darstellung steht unten am Daumen.
    @ToolbarContentBuilder
    private func toolbarItems(_ store: ReaderStore, _ model: ReadingDocModel) -> some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            if store.state.isRefreshing {
                ProgressView()
                    .accessibilityLabel("Lädt neu")
            }
        }
        ToolbarItem(placement: .topBarTrailing) {
            actionsMenu(store, model)
        }
    }

    /// Entscheidungen nach dem Lesen, Stapel, Original und Teilen.
    private func actionsMenu(_ store: ReaderStore, _ model: ReadingDocModel) -> some View {
        Menu {
            Section {
                if model.decisions.fertig {
                    Button {
                        decide(store, close: true) { await $0.finish() }
                    } label: {
                        Label("Fertig, weg", systemImage: "checkmark.circle")
                    }
                    .disabled(store.busy.contains("fertig"))
                }
                if model.vault {
                    Button {
                        moveToVault(store, wiki: true)
                    } label: {
                        Label(model.ingest != nil ? "Ingest entwerfen" : "In den Vault", systemImage: model.ingest != nil ? "books.vertical" : "archivebox")
                    }
                    .disabled(store.busy.contains("vault"))
                    Button {
                        moveToVault(store, wiki: false)
                    } label: {
                        Label("Nur in den Vault, ohne Wiki", systemImage: "doc")
                    }
                    .disabled(store.busy.contains("vault"))
                }
                if model.decisions.zurueck {
                    Button {
                        decide(store) { await $0.setStatus(.stack) }
                    } label: {
                        Label("Zurück auf den Stapel", systemImage: "arrow.uturn.backward")
                    }
                    .disabled(store.busy.contains("status"))
                }
            } header: {
                Text("Status: \(model.doc.status.label)")
            }
            if model.ingest != nil, hasIngestItem(ingestStatus(store, model)) {
                Section {
                    ingestMenuItems(ingestStatus(store, model))
                } header: {
                    Text("Wiki")
                }
            }
            Section {
                Button {
                    services?.context.toasts.signal(.selection)
                    showsStack = true
                } label: {
                    Label("Stapel", systemImage: "books.vertical")
                }
                if let url = original(model) {
                    Button {
                        ExternalLink.open(url)
                    } label: {
                        Label("Original", systemImage: "safari")
                    }
                    if let comments = comments(model) {
                        Button {
                            ExternalLink.open(comments)
                        } label: {
                            Label("Kommentare", systemImage: "bubble.left.and.bubble.right")
                        }
                    }
                    ShareLink(item: url) {
                        Label("Teilen", systemImage: "square.and.arrow.up")
                    }
                }
            }
        } label: {
            Image(systemName: "ellipsis")
        }
        .accessibilityLabel("Aktionen")
    }

    // MARK: Blatt „Stapel“

    /// Erst das Blatt schließen, dann `action`.
    private func after(_ action: @escaping @MainActor () -> Void) {
        afterSheet = action
        showsStack = false
    }

    private func sheetDismissed() {
        let action = afterSheet
        afterSheet = nil
        action?()
    }

    // MARK: Entscheiden

    /// „Fertig, weg“, „In den Vault“, „Zurück auf den Stapel“; danach keine Leiste am Ende mehr.
    /// Mit `close` („Fertig, weg“) schließt sich die Leseansicht; die Meldung mit „Rückgängig“
    /// bleibt in der Ansicht darunter stehen.
    /// „Ingest entwerfen“ (`wiki`): Notiz in den Vault, danach entwirft der Server; der `IngestStore`
    /// erfährt es und fragt nach, bis der Entwurf bereit ist. Die Leiste „Wiki“ zeigt so lange den
    /// Stand, und der fertige Entwurf öffnet sich von selbst (`followsDraft`). Liegt er schon bereit
    /// (der Nachtlauf entwirft oft vor dem Lesen), geht die Prüfansicht gleich auf.
    private func moveToVault(_ store: ReaderStore, wiki: Bool) {
        let id = docID
        decide(store) { reader in
            guard await reader.moveToVault(wiki: wiki) else { return false }
            if wiki, services?.ingest != nil {
                followsDraft = true
                if reader.model?.ingest?.status == IngestStatus.ready {
                    openReviewWhenReady(IngestStatus.ready)
                } else {
                    services?.ingest?.record(id, status: IngestStatus.waiting)
                }
            }
            return true
        }
    }

    private func decide(_ store: ReaderStore, close: Bool = false, _ action: @escaping @MainActor (ReaderStore) async -> Bool) {
        services?.context.toasts.signal(.selection)
        Task {
            guard await action(store) else { return }
            decisionsClosed = true
            if close { dismiss() }
        }
    }

    // MARK: Springen und Öffnen

    /// Einmal beim ersten Stand: mit `#weiter` zur Lesestelle.
    private func positionIfNeeded(_ model: ReadingDocModel) {
        guard !positioned else { return }
        positioned = true
        if resume, model.weiter > 0 { scrollRequest = ReaderScrollRequest(offset: model.weiter) }
    }

    /// Link im Text: eigener Server nativ (Leseansicht) oder als Pfad an die App, sonst Safari.
    private func open(_ url: URL, _ services: ReaderServices) {
        services.context.toasts.signal(.selection)
        guard let host = url.host(), host == services.context.api.baseURL.host() else {
            ExternalLink.open(url)
            return
        }
        var path = url.path()
        if let query = url.query() { path += "?\(query)" }
        if let fragment = url.fragment() { path += "#\(fragment)" }
        openWebPath(path, services)
    }

    /// Web-Pfad eines Links oder Bereichs: Artikel nativ, alles andere entscheidet die App.
    private func openWebPath(_ path: String, _ services: ReaderServices) {
        if case .reader(let id, let resume)? = ReadingRoute(webPath: path) {
            if id != docID { next = ReaderLinkTarget(docID: id, resume: resume) }
        } else {
            services.context.openPath(path)
        }
    }

    // MARK: Laden

    /// Erster Auftritt: Store anlegen, gespeicherten Stand zeigen und laden; danach beim
    /// Wiederkommen (zurück aus einem anderen Artikel) neu laden.
    private func start() async {
        guard let services else { return }
        if let store {
            if !store.state.isRefreshing { await store.refresh() }
            return
        }
        let store = ReaderStore(context: services.context, docID: docID, buffer: services.buffer)
        keeper = ReaderKeeper(store: store, images: ReaderImageLoader(api: services.context.api))
        await store.load()
    }
}
