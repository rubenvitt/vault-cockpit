import AVFAudio
import CockpitShared
import Foundation
import Network
import Observation
import WatchLink

/// Was die nativen Bildschirme einer Anmeldung teilen: API mit dem Geräte-Token, Zwischenspeicher,
/// Meldungen und die Stores. `AppModel` legt sie nach jedem Login neu an; `MainView` gibt sie
/// als Environment weiter (`@Environment(CockpitSession.self)`).
@MainActor
@Observable
final class CockpitSession {
    let context: CockpitContext
    /// Schnelleingabe, gestörte Dienste und Zeitzone; ohne Tagesbogen auch Aufgaben und Termine von heute.
    let week: WeekStore
    /// Puffer der Leseansicht (Fortschritt, Entscheidungen ohne Netz), einer je Anmeldung.
    let reading: ReadingBuffer
    /// Eingang und „Hinzufügen“, Stapel: bleiben beim Wechsel der Bereiche stehen.
    let inbox: InboxStore
    let stack: StackStore
    /// Ingest-Übersicht: Zähler der Unternavigation und Stand der Abzeichen in Stapel und Leseansicht.
    let ingest: IngestStore
    /// „Weiter“: wo jeder Text steht und was als Nächstes geht.
    let weiter: WeiterStore
    /// „Fragen“: Gespräche; ein einzelnes Gespräch hat seinen eigenen Store.
    let ask: AskStore
    /// Einstellungen mit API-Tokens, Kurzbefehlen und Sicherung; Zustand der Dienste.
    let settings: SettingsStore
    let tokens: TokensStore
    let shortcuts: ShortcutsStore
    let backup: BackupStore
    let health: HealthStore
    /// „Heute“ mit Tagesplanung und Tagesabschluss; Sprechen statt Tippen.
    let sheets: SheetStore
    let dictation: DictationStore

    @ObservationIgnored private var monitor: NWPathMonitor?
    @ObservationIgnored private var online = true
    @ObservationIgnored private var interruptions: NSObjectProtocol?

    init(serverURL: URL, token: String) {
        context = CockpitContext(
            api: CockpitAPI(baseURL: serverURL, token: token),
            snapshots: .applicationSupport(),
            outbox: .applicationSupport()
        )
        week = WeekStore(context: context)
        reading = ReadingBuffer(context: context)
        inbox = InboxStore(context: context)
        stack = StackStore(context: context)
        ingest = IngestStore(context: context)
        weiter = WeiterStore(context: context)
        ask = AskStore(context: context)
        settings = SettingsStore(context: context)
        tokens = TokensStore(context: context)
        shortcuts = ShortcutsStore(context: context)
        backup = BackupStore(context: context)
        health = HealthStore(context: context)
        sheets = SheetStore(context: context, drafts: .applicationSupport())
        dictation = DictationStore(engine: DictationEngines.current(), directory: DictationStore.defaultDirectory)
        week.capture.standard = .auto
        week.capture.onSorting = { [sheets] in Task { await sheets.refresh() } }
        dictation.deliver = { [sheets, capture = week.capture] item, text in
            // Ist der Bogen inzwischen abgeschickt, landet das Gesprochene in der Schnelleingabe statt nirgends.
            if let draft = item.draftID, let block = item.blockID, sheets.append(text, recording: item.id, toBlock: block, draftID: draft) { return true }
            if item.fromWatch == true { return capture.receive(text, id: item.id, created: item.created) }
            return capture.take(text, id: item.id, created: item.created)
        }
        dictation.onResult = { item, text in
            guard item.fromWatch == true else { return }
            WatchInbox.shared.send(MemoReceipt(id: item.id, text: text, problem: text == nil ? item.error : nil))
        }
    }

    var toasts: ToastCenter { context.toasts }

    /// Beobachtet das Netz und schickt, was im Puffer der Schnelleingabe wartet (auch nach dem Login).
    func start() {
        let monitor = NWPathMonitor()
        // Läuft auf der Queue des Monitors, nicht auf dem Main Actor; deshalb ausdrücklich @Sendable.
        monitor.pathUpdateHandler = { @Sendable [weak self] path in
            let online = path.status == .satisfied
            Task { @MainActor in self?.network(online: online) }
        }
        monitor.start(queue: DispatchQueue(label: "dev.rubeen.cockpit.netz"))
        self.monitor = monitor
        Task { await week.capture.resume() }
        Task { await reading.resume() }
        Task { await dictation.resume() }
        // Anruf oder Siri beenden die Aufnahme; was gesagt wurde, bleibt.
        interruptions = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            guard raw == AVAudioSession.InterruptionType.began.rawValue else { return }
            Task { @MainActor in await self?.dictation.finish() }
        }
    }

    /// Abmelden oder neue Anmeldung: Netz, Vorschau und Wiederholung anhalten, Meldungen weg.
    func stop() {
        monitor?.cancel()
        monitor = nil
        week.capture.stop()
        reading.stop()
        sheets.stop()
        if let interruptions { NotificationCenter.default.removeObserver(interruptions) }
        interruptions = nil
        Task { await dictation.finish() }
        context.toasts.dismissAll()
    }

    /// App wieder im Vordergrund: Puffer senden, eine ältere Woche neu laden (wie `visibilitychange` im Web).
    func foreground() async {
        await week.capture.flush()
        await reading.flush()
        await dictation.resume()
        await sheets.refresh()
        if let updated = week.state.lastUpdated, context.now().timeIntervalSince(updated) > 60, !week.state.isRefreshing {
            await week.refresh()
        }
    }

    /// Netz zurück: Puffer senden, und was ohne Netz alt blieb, neu laden.
    private func network(online: Bool) {
        // Zurück online sendet der Puffer des Lesens selbst.
        reading.setOnline(online)
        let back = online && !self.online
        self.online = online
        guard back else { return }
        Task {
            await dictation.resume()
            await week.capture.flush()
            await sheets.refresh()
            if week.state.isStale || week.state.isOffline { await week.refresh() }
            // Die übrigen nur, wenn sie schon etwas zeigen.
            if inbox.model != nil, inbox.state.isStale || inbox.state.isOffline { await inbox.refresh() }
            if stack.model != nil, stack.state.isStale || stack.state.isOffline { await stack.refresh() }
            if ingest.model != nil, ingest.state.isStale || ingest.state.isOffline { await ingest.refresh() }
            if weiter.model != nil, weiter.state.isStale || weiter.state.isOffline { await weiter.refresh() }
            if ask.model != nil, ask.state.isStale || ask.state.isOffline { await ask.refresh() }
            if settings.model != nil, settings.state.isStale || settings.state.isOffline { await settings.refresh() }
            if health.model != nil, health.state.isStale || health.state.isOffline { await health.recheck() }
        }
    }
}
