import CockpitShared
import SwiftUI

/// Rahmen nach dem Login: Reiter Heute, Sichten, Lesen und Weiter, dazu die Suche als
/// eigener Reiter rechts in der Tableiste. Die Tableiste ist Liquid Glass und zieht sich beim
/// Scrollen zusammen; läuft etwas, steht der Player als Zubehör darüber (`NowPlayingAccessory`).
/// Notiz, Graph, Zustand und die Einstellungen kommen als Blatt mit eigenem Stapel
/// (`AppModel.pageSheet`), „Hinzufügen“ als Blatt über allen Reitern. App und Sitzung stehen im
/// Environment (`@Environment(AppModel.self)`, `@Environment(CockpitSession.self)`).
@MainActor
struct MainView: View {
    @Bindable var model: AppModel
    let session: CockpitSession

    var body: some View {
        TabView(selection: $model.tab) {
            Tab("Heute", systemImage: "square.and.pencil", value: AppTab.today) {
                TodayTab(model: model, session: session)
            }
            Tab("Sichten", systemImage: "tray.full", value: AppTab.inbox) {
                InboxTab(model: model, session: session)
            }
            .badge(session.inbox.model?.left ?? 0)
            Tab("Lesen", systemImage: "book", value: AppTab.reading) {
                LibraryTab(model: model, session: session)
            }
            Tab("Weiter", systemImage: "arrow.forward.circle", value: AppTab.weiter) {
                WeiterTab(model: model, session: session)
            }
            .badge(session.ingest.readyCount ?? 0)
            Tab(value: AppTab.search, role: .search) {
                SearchTab()
            }
        }
        .tabBarMinimizeBehavior(.onScrollDown)
        .tabViewBottomAccessory(isEnabled: model.nowPlaying != nil) {
            NowPlayingAccessory(model: model)
        }
        .tint(Theme.accent)
        .sensoryFeedback(.selection, trigger: model.tab)
        // Haptik der Stores (Abhaken, Fehler, Auswahl), wie `{type: 'haptik'}` im Web.
        .sensoryFeedback(trigger: session.toasts.haptic) { _, event in
            guard let event else { return nil }
            switch event.intent {
            case .selection: return SensoryFeedback.selection
            case .success: return SensoryFeedback.success
            case .error: return SensoryFeedback.error
            }
        }
        .sheet(item: $model.pageSheet) { sheet in
            // App, Sitzung und Lesedienste ausdrücklich auch im Blatt (Notiz, Graph, Zustand …).
            PageSheetView(model: model, sheet: sheet)
                .environment(model)
                .environment(session)
                .readerServices(ReaderServices(context: session.context, buffer: session.reading, ingest: session.ingest))
        }
        .sheet(isPresented: $model.showsAdd) {
            HinzufuegenSheet(model: model, store: session.inbox, toasts: session.toasts)
        }
        .environment(model)
        .environment(session)
        // Kontext und Puffer für Leseansichten, auch aus Blättern heraus.
        .readerServices(ReaderServices(context: session.context, buffer: session.reading, ingest: session.ingest))
        // Zahl bereiter Entwürfe am Reiter „Weiter“ (und ob es den Ingest gibt).
        .task {
            if session.ingest.model == nil { await session.ingest.load() }
        }
    }
}

// MARK: Reiter

/// Reiter „Sichten“: der Eingang, eine Karte nach der anderen.
@MainActor
struct InboxTab: View {
    @Bindable var model: AppModel
    let session: CockpitSession

    var body: some View {
        NavigationStack(path: $model.inboxPath) {
            EingangScreen(model: model, store: session.inbox, toasts: session.toasts)
                .safeAreaInset(edge: .top, spacing: 0) {
                    LesenPufferBanner(buffer: session.reading, toasts: session.toasts)
                        .animation(.snappy, value: session.reading.entries.isEmpty)
                }
                .navigationTitle("Sichten")
                .toolbarTitleDisplayMode(.inlineLarge)
                .toolbar { RootToolbar(model: model, toasts: session.toasts) }
                .readingDestinations(model: model, session: session)
        }
    }
}

/// Reiter „Lesen“: der Stapel und, über die Chips darüber, Folgen, Markiert, Wiedersehen,
/// Ingest, Wissen und Feeds (`AppModel.readingSection`).
@MainActor
struct LibraryTab: View {
    @Bindable var model: AppModel
    let session: CockpitSession

    var body: some View {
        NavigationStack(path: $model.libraryPath) {
            LesenScreen(model: model, session: session)
                .toolbar { RootToolbar(model: model, toasts: session.toasts) }
                .readingDestinations(model: model, session: session)
        }
    }
}

/// Reiter „Weiter“: was nach dem Lesen ansteht (Prüfen, Anhören, Entscheiden, Weiterlesen).
@MainActor
struct WeiterTab: View {
    @Bindable var model: AppModel
    let session: CockpitSession

    var body: some View {
        NavigationStack(path: $model.weiterPath) {
            WeiterScreen(model: model, store: session.weiter, toasts: session.toasts)
                .safeAreaInset(edge: .top, spacing: 0) {
                    LesenPufferBanner(buffer: session.reading, toasts: session.toasts)
                        .animation(.snappy, value: session.reading.entries.isEmpty)
                }
                .navigationTitle("Weiter")
                .toolbarTitleDisplayMode(.inlineLarge)
                .toolbar { RootToolbar(model: model, toasts: session.toasts) }
                .readingDestinations(model: model, session: session)
        }
    }
}

/// Reiter „Heute“: das Blatt; darauf liegen der Bogen, die Woche, „Woche planen“ und der Rückblick.
@MainActor
struct TodayTab: View {
    @Bindable var model: AppModel
    let session: CockpitSession

    var body: some View {
        NavigationStack(path: $model.todayPath) {
            TodayScreen(model: model, session: session)
                .navigationDestination(for: TodayDestination.self) { destination in
                    switch destination {
                    case .sheet(let kind):
                        SheetScreen(model: model, session: session, kind: kind)
                    case .week:
                        WeekScreen(model: model, store: session.week, toasts: session.toasts).tint(Theme.accent)
                    case .plan(let week, let query, let flame):
                        PlanScreen(model: model, store: session.plan, toasts: session.toasts, can: session.week.model?.capabilities ?? .all, week: week, query: query, focusFlame: flame).tint(Theme.accent)
                    case .review:
                        ReviewScreen(model: model, store: session.review, toasts: session.toasts).tint(Theme.accent)
                    }
                }
        }
        .tint(Ink.ink)
    }
}

/// Reiter „Suche“: die Suche im Vault; Treffer öffnen sich auf demselben Stapel.
@MainActor
struct SearchTab: View {
    var body: some View {
        NavigationStack {
            SearchScreen(query: "")
        }
    }
}

/// Knöpfe oben rechts auf den Wurzeln der Reiter: Hinzufügen und Einstellungen.
@MainActor
struct RootToolbar: ToolbarContent {
    let model: AppModel
    let toasts: ToastCenter

    var body: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button {
                toasts.signal(.selection)
                model.showsAdd = true
            } label: {
                Image(systemName: "plus")
            }
            .accessibilityLabel("Hinzufügen")
            .accessibilityHint("Adresse speichern oder PDF hochladen")
            Button {
                toasts.signal(.selection)
                model.open(page: .settings(section: nil))
            } label: {
                Image(systemName: "gearshape")
            }
            .accessibilityLabel("Einstellungen")
        }
    }
}

// MARK: Ziele des Lesens

extension View {
    /// Ziele auf dem Stapel eines Lese-Reiters (Leseansicht, Neue Folge, Prüfansicht und Bereiche,
    /// die jemand als Link auf den Stapel legt).
    @MainActor
    func readingDestinations(model: AppModel, session: CockpitSession) -> some View {
        navigationDestination(for: ReadingRoute.self) { route in
            ReadingDestination(route: route, model: model, session: session)
        }
    }
}

/// Bildschirm zu einem Ziel des Lesens. Bereiche kommen nur hierher, wenn jemand sie als Link auf
/// den Stapel legt; `AppModel.open(reading:)` wählt sie sonst als Reiter bzw. Bereich. Den Filter
/// von „Markiert“ (`AppModel.highlightQuery`) und das Zeitfenster der neuen Folge
/// (`AppModel.newEpisodeZeit`) hält die App (`@Environment(AppModel.self)`).
@MainActor
struct ReadingDestination: View {
    let route: ReadingRoute
    let model: AppModel
    let session: CockpitSession

    var body: some View {
        switch route {
        case .weiter:
            WeiterScreen(model: model, store: session.weiter, toasts: session.toasts)
        case .reader(let id, let highlight, let resume):
            ReaderScreen(docID: id, anchor: ReaderAnchor(highlight: highlight, resume: resume))
        case .newEpisode:
            NeueFolgeScreen()
        case .ingestReview(let id):
            IngestReviewScreen(docID: id)
                .id(id)
        case .ingest:
            IngestScreen(model: model, store: session.ingest, toasts: session.toasts)
        case .inbox:
            EingangScreen(model: model, store: session.inbox, toasts: session.toasts)
        case .stack:
            StapelScreen(model: model, store: session.stack, ingest: session.ingest, toasts: session.toasts)
        case .highlights:
            MarkiertScreen()
        case .review(let week):
            WiedersehenScreen(week: week)
        case .episodes:
            FolgenScreen()
        case .add, .listen:
            // Blatt bzw. Player über `AppModel.open(reading:)`; hier nur der Vollständigkeit halber.
            EingangScreen(model: model, store: session.inbox, toasts: session.toasts)
        }
    }
}

// MARK: Blatt mit Seiten

/// Blatt mit einer Seite (Notiz, Graph, Suche, Zustand, Einstellungen) und eigenem Stapel: Links
/// darin legen die nächste Seite obendrauf (`AppModel.open(page:)`), „Fertig“ schließt alles.
@MainActor
struct PageSheetView: View {
    @Bindable var model: AppModel
    let sheet: PageSheet

    var body: some View {
        NavigationStack(path: $model.pageSheetPath) {
            PageView(route: sheet.root)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Fertig") { model.closePageSheet() }
                    }
                }
                .navigationDestination(for: PageRoute.self) { route in
                    PageView(route: route)
                }
        }
    }
}

/// Bildschirm zu einer Seite des Cockpits (`PageRoute`). Braucht einen `NavigationStack`.
@MainActor
struct PageView: View {
    let route: PageRoute

    var body: some View {
        switch route {
        case .note(let path, let anchor):
            NoteScreen(path: path, anchor: anchor)
        case .graph(let path):
            GraphScreen(path: path)
        case .search(let query):
            SearchScreen(query: query)
        case .wholeGraph(let focus):
            // Ob es Notizseiten gibt, sagt erst eine Antwort; bis dahin wie `SearchStore.opensNotes`: ja.
            WholeGraphScreen(focus: focus, canOpenNotes: true)
        case .wissen(let query):
            WissenScreen(query: query)
                .navigationTitle("Wissen")
                .navigationBarTitleDisplayMode(.inline)
        case .health:
            HealthScreen()
        case .settings(let section):
            if let section {
                SettingsSectionScreen(sectionID: section)
            } else {
                SettingsScreen()
            }
        case .feeds:
            FeedsScreen()
                .navigationTitle("Feeds")
                .navigationBarTitleDisplayMode(.inline)
        }
    }
}
