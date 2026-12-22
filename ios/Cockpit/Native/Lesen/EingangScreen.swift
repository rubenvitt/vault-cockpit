import CockpitShared
import SwiftUI

/// Sichten nativ (`/lesen/eingang` im Web): der Eingang als Kartenstapel. Die oberste Karte wischt
/// man nach links (weg), rechts (lesen), unten (Stapel) oder oben (Ingest), oder man nimmt
/// die Glas-Leiste darunter; ein Tipp auf die Karte öffnet den Text zum Reinlesen, ohne zu
/// entscheiden. Unter der Karte liegen die nächsten echten Karten (`InboxStore.upcoming`), nach
/// einer Entscheidung steht die nächste sofort da. Beim Ziehen sagen Stempel, Farbe des
/// Hintergrunds und der passende Knopf, wohin es geht; an der Schwelle und beim Loslassen gibt es
/// Haptik. Dazu Rückgängig, Gruppenfilter und „heute x von y“ als Ring.
@MainActor
struct EingangScreen: View {
    let model: AppModel
    let store: InboxStore
    let toasts: ToastCenter

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var swipe: EingangSwipe?
    @GestureState private var isDragging = false
    @State private var flight: EingangFlight?
    @State private var cardSize: CGSize = .zero
    @State private var screenSize: CGSize = .zero
    /// Zählt Entscheidungen und Rückgängig für die Haptik.
    @State private var committed = 0
    @State private var undone = 0

    /// Wohin die Karte neigt, wie weit bis zur Schwelle und ob Loslassen entscheidet.
    private var leaning: TriageMove? { flight?.move ?? swipe?.leaning }
    private var pull: Double { flight != nil ? 1 : (swipe?.progress(card: cardSize) ?? 0) }
    private var toward: TriageMove? { flight?.move ?? swipe?.target(card: cardSize) }
    /// Die oberste Karte fliegt gerade hinaus.
    private var isFlying: Bool {
        guard let flight else { return false }
        return store.card?.id == flight.id
    }

    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .background { backdrop }
            .background {
                GeometryReader { proxy in
                    Color.clear
                        .onAppear { screenSize = proxy.size }
                        .onChange(of: proxy.size) { _, size in screenSize = size }
                }
            }
            .toasts(toasts)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let inbox = store.model, store.card != nil || store.isLoadingNext || inbox.undo != nil {
                    actions(inbox)
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if store.state.isRefreshing && store.model != nil && store.card == nil {
                        ProgressView()
                            .accessibilityLabel("Lädt neu")
                    }
                }
            }
            // An der Schwelle rastet es ein, zurück darunter löst es sich; Loslassen und Rückgängig eigens.
            .sensoryFeedback(trigger: swipe?.target(card: cardSize)) { old, new in
                if new != nil { return SensoryFeedback.impact(weight: .medium) }
                return old != nil ? SensoryFeedback.impact(flexibility: .soft, intensity: 0.6) : nil
            }
            .sensoryFeedback(.impact(weight: .light), trigger: committed)
            .sensoryFeedback(.impact(flexibility: .rigid, intensity: 0.8), trigger: undone)
            .sensoryFeedback(trigger: isEmpty) { _, empty in empty && committed > 0 ? SensoryFeedback.success : nil }
            .onChange(of: isDragging) { _, dragging in
                // Abgebrochenes Ziehen (System-Geste): Karte zurück. Nach `onEnded` ist `swipe` schon nil.
                guard !dragging else { return }
                Task { @MainActor in
                    guard swipe != nil, flight == nil else { return }
                    withAnimation(Motion.of(Motion.bounce, reduced: reduceMotion)) { swipe = nil }
                }
            }
            // Die Karte ist aus dem Stapel (oder zurück): Der Flug ist vorbei.
            .onChange(of: store.card?.id) { _, _ in
                flight = nil
                swipe = nil
            }
            .task { await appear() }
    }

    /// Alles gesichtet (und nichts mehr unterwegs).
    private var isEmpty: Bool {
        store.model != nil && store.card == nil && !store.isLoadingNext
    }

    // MARK: Inhalt

    @ViewBuilder private var content: some View {
        if let inbox = store.model {
            VStack(spacing: 10) {
                header(inbox)
                LoadStatusView(state: store.state, hasModel: true)
                    .padding(.horizontal, 18)
                if store.card != nil {
                    deck
                } else if store.isLoadingNext {
                    // Der Vorrat ist leer, die nächsten Karten kommen noch.
                    EingangPlaceholderCard()
                        .padding(.horizontal, 18)
                        .padding(.bottom, 28)
                        .frame(maxWidth: 560)
                        .transition(.opacity)
                } else {
                    empty(inbox)
                }
            }
        } else if let error = store.state.error, !store.state.isRefreshing {
            LoadFailedView(title: "Eingang nicht geladen", error: error) {
                Task { await store.refresh() }
            }
        } else {
            EingangPlaceholderCard()
                .padding(18)
                .frame(maxWidth: 560)
        }
    }

    /// Links der Gruppenfilter als Glas-Menü, rechts „5 von 17 heute“ mit Ring.
    private func header(_ inbox: ReadingInboxModel) -> some View {
        HStack(spacing: 12) {
            if inbox.showGroups {
                groupMenu(inbox)
            }
            Spacer(minLength: 0)
            if inbox.today.total > 0 {
                HStack(spacing: 8) {
                    ProgressRing(value: inbox.progress)
                    (Text("\(inbox.today.seen)").fontWeight(.semibold).foregroundStyle(Theme.text)
                        + Text(" von \(inbox.today.total) heute"))
                        .font(.subheadline.monospacedDigit())
                        .foregroundStyle(Theme.text2)
                        .contentTransition(.numericText(value: Double(inbox.today.seen)))
                        .animation(Motion.snap, value: inbox.today.seen)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(inbox.progressLabel)
            }
        }
        .frame(minHeight: 38)
        .padding(.horizontal, 18)
        .padding(.top, 4)
    }

    /// „Alle Feeds“, je Gruppe mit Zahl, „Ohne Feed“; ein Tipp wählt sofort, geladen wird danach.
    private func groupMenu(_ inbox: ReadingInboxModel) -> some View {
        Menu {
            Picker("Gruppe", selection: Binding(get: { store.group ?? "" }, set: { select(group: $0.isEmpty ? nil : $0) })) {
                Text("Alle Feeds").tag("")
                ForEach(inbox.groups) { group in
                    Text(group.count.map { "\(group.name) (\($0))" } ?? group.name).tag(group.id)
                }
                Text("Ohne Feed (\(inbox.noFeedCount))").tag(ReadingGroupFilter.noFeed)
            }
        } label: {
            HStack(spacing: 6) {
                Text(groupLabel(inbox))
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.caption.weight(.bold))
                    .accessibilityHidden(true)
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.text)
            .padding(.horizontal, 14)
            .frame(minHeight: 38)
            .contentShape(Capsule())
            .glassEffect(.regular.interactive(), in: .capsule)
        }
        .accessibilityLabel("Gruppe: \(groupLabel(inbox))")
    }

    private func groupLabel(_ inbox: ReadingInboxModel) -> String {
        guard let group = store.group else { return "Alle Feeds" }
        if group == ReadingGroupFilter.noFeed { return "Ohne Feed" }
        return inbox.groups.first { $0.id == group }?.name ?? "Gruppe"
    }

    private func select(group: String?) {
        guard group != store.group else { return }
        toasts.signal(.selection)
        Task { await store.load(group: group) }
    }

    // MARK: Kartenstapel

    /// Die oberste Karte und bis zu zwei echte darunter. Zieht man die oberste weg, rücken die
    /// unteren schon nach.
    private var deck: some View {
        let cards = Array(([store.card].compactMap { $0 } + store.upcoming).prefix(3))
        // 0…1: wie weit die unteren Karten nachgerückt sind.
        let lift = isFlying ? 1 : pull
        return ZStack {
            ForEach(Array(cards.enumerated()).reversed(), id: \.element.id) { index, card in
                if index == 0 {
                    topCard(card)
                        .zIndex(3)
                } else {
                    EingangCard(card: card)
                        .scaleEffect(scale(depth: Double(index) - lift), anchor: .bottom)
                        .offset(y: drop(depth: Double(index) - lift))
                        .opacity(index == 2 ? 0.55 + 0.45 * lift : 1)
                        .zIndex(Double(3 - index))
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                        .transition(.opacity)
                }
            }
        }
        .padding(.horizontal, 18)
        .padding(.top, 2)
        .padding(.bottom, 28)
        .frame(maxWidth: 560)
        .frame(maxHeight: .infinity, alignment: .top)
        .animation(Motion.of(Motion.settle, reduced: reduceMotion), value: cards.map(\.id))
    }

    /// Karten darunter sind etwas kleiner und schauen unten heraus.
    private func scale(depth: Double) -> CGFloat { CGFloat(1 - 0.045 * max(0, depth)) }
    private func drop(depth: Double) -> CGFloat { CGFloat(12 * max(0, depth)) }

    private func topCard(_ card: InboxCard) -> some View {
        EingangCard(card: card, leaning: leaning, pull: pull, isCommitted: toward != nil)
            .background {
                GeometryReader { proxy in
                    Color.clear
                        .onAppear { cardSize = proxy.size }
                        .onChange(of: proxy.size) { _, size in cardSize = size }
                }
            }
            .shadow(color: .black.opacity(0.10 + 0.08 * pull), radius: CGFloat(18 + 10 * pull), y: 8)
            .rotationEffect(.degrees(rotation(for: card)), anchor: .bottom)
            .offset(offset(for: card))
            .opacity(flight?.id == card.id ? 0 : 1)
            .contentShape(RoundedRectangle(cornerRadius: Theme.deckRadius, style: .continuous))
            .onTapGesture { peek(card) }
            .highPriorityGesture(drag)
            .accessibilityElement(children: .combine)
            .accessibilityHint("Nach links wischen: weg. Nach rechts: jetzt lesen. Nach unten: auf den Stapel. Doppeltippen: reinlesen.")
            .accessibilityAction(named: "Weg") { decide(.weg) }
            .accessibilityAction(named: "Auf den Stapel") { decide(.stapel) }
            .accessibilityAction(named: "Jetzt lesen") { decide(.lesen) }
            .accessibilityActions {
                if store.model?.canFile(card) == true { Button("Ingest entwerfen") { decide(.ingest) } }
            }
            .id(card.id)
            .transition(.asymmetric(insertion: .identity, removal: .opacity))
    }

    /// Farbschein in der Richtung, in die die Karte geht (hinter dem Stapel).
    @ViewBuilder private var backdrop: some View {
        ZStack {
            Theme.bg
            if let leaning {
                RadialGradient(colors: [leaning.color.opacity(0.28), .clear], center: glowCenter(leaning), startRadius: 10, endRadius: 420)
                    .opacity(pull)
                    .transition(.opacity)
            }
        }
        .ignoresSafeArea()
        .animation(.easeOut(duration: 0.2), value: leaning)
    }

    private func glowCenter(_ move: TriageMove) -> UnitPoint {
        switch move {
        case .weg: .leading
        case .lesen: .trailing
        case .stapel: .bottom
        case .ingest: .top
        }
    }

    /// „Nichts zu sichten“ mit Weg zum Stapel, darunter gleich „Adresse speichern“ (offen wie im Web).
    private func empty(_ inbox: ReadingInboxModel) -> some View {
        ScrollView {
            VStack(spacing: 28) {
                VStack(spacing: 10) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 64))
                        .symbolRenderingMode(.hierarchical)
                        .foregroundStyle(Theme.ok)
                        .symbolEffect(.bounce, value: isEmpty)
                        .accessibilityHidden(true)
                    Text("Nichts zu sichten")
                        .font(.title2.weight(.bold))
                        .foregroundStyle(Theme.text)
                    Text(inbox.today.seen > 0 ? "Heute \(inbox.today.seen) gesichtet." : "Alles gesichtet.")
                        .font(.body)
                        .foregroundStyle(Theme.text2)
                    Button {
                        toasts.signal(.selection)
                        model.show(.stapel)
                    } label: {
                        Label("Zum Stapel", systemImage: "books.vertical")
                    }
                    .buttonStyle(GlassCapsuleButtonStyle(tint: Theme.accent, height: 50))
                    .padding(.top, 8)
                }
                .padding(.top, 48)
                .frame(maxWidth: .infinity)
                VStack(alignment: .leading, spacing: 8) {
                    Text("Adresse speichern")
                        .font(.headline)
                        .foregroundStyle(Theme.text)
                        .accessibilityAddTraits(.isHeader)
                    EingangSaveForm(store: store)
                }
            }
            .padding(18)
            .frame(maxWidth: 560)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await store.refresh() }
        .transition(.opacity.combined(with: .scale(scale: 0.96)))
    }

    // MARK: Leiste

    /// Glas-Leiste unten: Rückgängig, Weg, Stapel, Lesen und (wo es geht) Ingest. Der Knopf, den
    /// die Vorsortierung vorschlägt, trägt einen Ring; beim Ziehen wächst der, zu dem es geht.
    private func actions(_ inbox: ReadingInboxModel) -> some View {
        let card = store.card
        let suggested = card?.suggestion?.decision.map(TriageMove.init)
        let canFile = card.map { inbox.canFile($0) } ?? false
        return GlassEffectContainer(spacing: 14) {
            HStack(spacing: 12) {
                Button {
                    undone += 1
                    Task { await store.undoLast() }
                } label: {
                    Image(systemName: "arrow.uturn.backward")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Theme.text2)
                }
                .buttonStyle(GlassIconButtonStyle(size: 46))
                .disabled(inbox.undo == nil || store.isUndoing || isFlying)
                .keyboardShortcut("z", modifiers: [])
                .accessibilityLabel(inbox.today.last.map { "Rückgängig: \($0.displayTitle)" } ?? "Rückgängig")
                moveButton(.weg, suggested: suggested, enabled: card != nil)
                    .keyboardShortcut(.leftArrow, modifiers: [])
                moveButton(.stapel, suggested: suggested, enabled: card != nil)
                    .keyboardShortcut(.downArrow, modifiers: [])
                readButton(suggested: suggested, enabled: card != nil)
                    .keyboardShortcut(.rightArrow, modifiers: [])
                if canFile {
                    moveButton(.ingest, suggested: suggested, enabled: true, size: 46)
                        .keyboardShortcut("a", modifiers: [])
                        .transition(.scale(scale: 0.6).combined(with: .opacity))
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 6)
        .padding(.bottom, 10)
        .frame(maxWidth: .infinity)
        .animation(Motion.of(Motion.snap, reduced: reduceMotion), value: canFile)
        .animation(Motion.of(Motion.snap, reduced: reduceMotion), value: toward)
        .animation(Motion.of(Motion.snap, reduced: reduceMotion), value: suggested)
    }

    /// Runder Knopf für Weg, Stapel oder Ingest.
    private func moveButton(_ move: TriageMove, suggested: TriageMove?, enabled: Bool, size: CGFloat = 58) -> some View {
        Button { decide(move) } label: {
            Image(systemName: move.symbol)
                .font((size > 50 ? Font.title3 : Font.body).weight(.bold))
                .foregroundStyle(move == .stapel ? Theme.text : move.color)
        }
        .buttonStyle(GlassIconButtonStyle(size: size))
        .overlay {
            if suggested == move && leaning == nil {
                Circle()
                    .strokeBorder(move.color.opacity(0.75), lineWidth: 2.5)
                    .transition(.opacity.combined(with: .scale(scale: 1.15)))
            }
        }
        .scaleEffect(emphasis(move))
        .opacity(dimming(move))
        .disabled(!enabled || isFlying || store.isUndoing)
        .accessibilityLabel(move.accessibilityLabel)
        .accessibilityValue(suggested == move ? "vorgeschlagen" : "")
    }

    /// „Lesen“ als breite Kapsel aus gefärbtem Glas: die Hauptaktion.
    private func readButton(suggested: TriageMove?, enabled: Bool) -> some View {
        Button { decide(.lesen) } label: {
            HStack(spacing: 6) {
                Text("Lesen")
                    .font(.body.weight(.semibold))
                Image(systemName: "arrow.right")
                    .font(.body.weight(.bold))
            }
            .foregroundStyle(Theme.onAccent)
            .padding(.horizontal, 22)
            .frame(height: 58)
            .contentShape(Capsule())
            .glassEffect(.regular.tint(Theme.accent).interactive(), in: .capsule)
        }
        .buttonStyle(PressScaleButtonStyle())
        .overlay {
            if suggested == .lesen && leaning == nil {
                Capsule()
                    .strokeBorder(Theme.text.opacity(0.55), lineWidth: 2.5)
                    .padding(-4)
                    .transition(.opacity)
            }
        }
        .scaleEffect(emphasis(.lesen))
        .opacity(dimming(.lesen))
        .disabled(!enabled || isFlying || store.isUndoing)
        .accessibilityLabel("Jetzt lesen")
        .accessibilityValue(suggested == .lesen ? "vorgeschlagen" : "")
    }

    /// Beim Ziehen wächst der Knopf, zu dem es geht; die anderen treten zurück.
    private func emphasis(_ move: TriageMove) -> CGFloat {
        guard let leaning else { return 1 }
        return CGFloat(leaning == move ? 1 + 0.12 * pull : 1 - 0.06 * pull)
    }

    private func dimming(_ move: TriageMove) -> Double {
        guard let leaning, leaning != move else { return 1 }
        return 1 - 0.5 * pull
    }

    // MARK: Entscheiden

    /// Ziehen der Karte; die Richtung legt `EingangSwipe` fest.
    private var drag: some Gesture {
        DragGesture(minimumDistance: 8, coordinateSpace: .global)
            .updating($isDragging) { _, dragging, _ in dragging = true }
            .onChanged { value in
                guard flight == nil, !store.isUndoing, let card = store.card else { return }
                var next = swipe ?? EingangSwipe(startX: value.startLocation.x, width: screenSize.width, allowsUp: store.model?.canFile(card) ?? false)
                next.update(value.translation)
                swipe = next
            }
            .onEnded { value in
                guard let ended = swipe else { return }
                if let target = ended.release(card: cardSize, predicted: value.predictedEndTranslation) {
                    decide(target)
                } else {
                    withAnimation(Motion.of(Motion.bounce, reduced: reduceMotion)) { swipe = nil }
                }
            }
    }

    /// Karte hinaus, dann nimmt der Store sie weg und sendet; die nächste liegt schon darunter.
    /// Bei „Lesen“ geht die Leseansicht sofort auf. Scheitert es, legt der Store die Karte zurück.
    private func decide(_ move: TriageMove) {
        guard let card = store.card, !isFlying, !store.isUndoing else { return }
        if move == .ingest, store.model?.canFile(card) != true { return }
        committed += 1
        if move == .lesen {
            model.libraryPath.append(.reader(id: card.id, resume: card.isStarted))
        }
        withAnimation(reduceMotion ? .easeOut(duration: 0.15) : .easeIn(duration: 0.2)) {
            flight = EingangFlight(id: card.id, move: move)
        }
        Task { @MainActor in
            // Erst fliegt die Karte hinaus, dann rückt der Stapel nach.
            try? await Task.sleep(nanoseconds: 190_000_000)
            guard store.card?.id == card.id else {
                flight = nil
                return
            }
            if let decision = move.decision {
                await store.decide(decision)
            } else {
                // Der Entwurf steht gleich als „wartet“ unter Ingest.
                if await store.file() { model.cockpit?.ingest.record(card.id, status: IngestStatus.waiting) }
            }
        }
    }

    /// Reinlesen: die Leseansicht der Karte, ohne zu entscheiden (sie bleibt im Eingang).
    private func peek(_ card: InboxCard) {
        guard flight == nil, swipe == nil else { return }
        toasts.signal(.selection)
        model.libraryPath.append(.reader(id: card.id, resume: card.isStarted))
    }

    private func offset(for card: InboxCard) -> CGSize {
        guard let flight, flight.id == card.id else { return swipe?.offset ?? .zero }
        guard !reduceMotion else { return .zero }
        let width = max(screenSize.width, 320) * 1.25
        let height = max(screenSize.height, 480)
        switch flight.move {
        case .weg: return CGSize(width: -width, height: 0)
        case .lesen: return CGSize(width: width, height: 0)
        case .stapel: return CGSize(width: 0, height: height * 0.8)
        case .ingest: return CGSize(width: 0, height: -height)
        }
    }

    private func rotation(for card: InboxCard) -> Double {
        guard !reduceMotion else { return 0 }
        guard let flight, flight.id == card.id else { return swipe?.rotation ?? 0 }
        switch flight.move {
        case .weg: return -14
        case .lesen: return 14
        case .stapel, .ingest: return 0
        }
    }

    // MARK: Laden

    /// Erster Auftritt: gespeicherter Stand und Laden; danach (zurück aus der Leseansicht, Reiter
    /// wieder gewählt) neu laden, wie das Web die Seite beim Zurückkommen neu holt.
    private func appear() async {
        if store.model == nil {
            await store.load(group: store.group)
        } else if !store.state.isRefreshing, !store.isDeciding {
            await store.refresh()
        }
    }
}

/// „Adresse speichern“: Adresse in den Lesestapel (`/aktion/lesen/speichern`); bleibt stehen,
/// bis es geklappt hat, damit ein zweiter Versuch dieselbe `cid` hat.
@MainActor
struct EingangSaveForm: View {
    let store: InboxStore
    /// Nach dem Speichern, z. B. „Jetzt lesen“ im Blatt „Hinzufügen“.
    var onSaved: ((ReadingActionDoc) -> Void)?

    @State private var url = ""
    @State private var shake: CGFloat = 0
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: 8) {
            TextField("https://… Artikel speichern", text: $url)
                .keyboardType(.URL)
                .textContentType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .focused($focused)
                .onSubmit(save)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: Theme.radius, style: .continuous)
                        .strokeBorder(focused ? Theme.accentLine : Theme.line)
                }
                .modifier(ShakeEffect(animatableData: shake))
                .accessibilityLabel("Adresse des Artikels")
            Button(action: save) {
                ZStack {
                    Text("Speichern").opacity(store.isSaving ? 0 : 1)
                    if store.isSaving {
                        ProgressView()
                            .tint(Theme.onAccent)
                    }
                }
                .frame(minHeight: 44)
                .padding(.horizontal, 6)
            }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.roundedRectangle(radius: Theme.radius))
            .tint(Theme.accent)
            .disabled(store.isSaving)
            .accessibilityLabel(store.isSaving ? "Speichert" : "Speichern")
        }
    }

    private func save() {
        let text = url.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty {
            withAnimation(.linear(duration: 0.3)) { shake += 1 }
        }
        Task {
            // Leer meldet der Store selbst („Bitte eine Adresse eingeben“).
            guard let doc = await store.save(url: text) else { return }
            url = ""
            focused = false
            onSaved?(doc)
        }
    }
}
