import CockpitShared
import SwiftUI

// MARK: Leiste unten

/// Glas-Leiste am unteren Rand (VCP-153): links der
/// Fortschritt als Ring mit „noch 8 min“ (antippen springt zur gespeicherten Lesestelle, solange
/// es eine gibt), rechts die Darstellung. Darüber, was im Puffer auf Netz wartet. Liest den
/// Fortschritt selbst, damit beim Scrollen nur sie neu gezeichnet wird.
@MainActor
struct ReaderControlBar: View {
    let store: ReaderStore
    let buffer: ReadingBuffer
    let toasts: ToastCenter
    let showsResume: Bool
    @Binding var level: Int
    @Binding var sans: Bool
    @Binding var theme: String
    let onResume: () -> Void

    @State private var showsAppearance = false

    private var waiting: [ReadingOutbox.Entry] {
        buffer.entries.filter { $0.docID == store.docID }
    }

    var body: some View {
        VStack(spacing: 8) {
            pending
            GlassEffectContainer(spacing: 10) {
                HStack(spacing: 10) {
                    progress
                    Button {
                        toasts.signal(.selection)
                        showsAppearance = true
                    } label: {
                        Image(systemName: "textformat.size")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(Theme.text)
                    }
                    .buttonStyle(GlassIconButtonStyle(size: 52))
                    .accessibilityLabel("Darstellung")
                    .popover(isPresented: $showsAppearance) {
                        ReaderAppearancePanel(level: $level, sans: $sans, theme: $theme)
                            .presentationCompactAdaptation(.popover)
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 6)
        .padding(.bottom, 8)
        .frame(maxWidth: 560)
        .frame(maxWidth: .infinity)
    }

    /// Ring, „noch 8 min“ bzw. „gelesen“ und der Anteil; mit Lesestelle „Weiterlesen“.
    private var progress: some View {
        let value = store.progress
        let percent = Int((min(1, max(0, value)) * 100).rounded())
        return Button(action: onResume) {
            HStack(spacing: 10) {
                ProgressRing(value: value, tint: Theme.accent, size: 24)
                Text(store.restLabel.isEmpty ? "\(percent) %" : store.restLabel)
                    .font(.callout.weight(.semibold).monospacedDigit())
                    .foregroundStyle(Theme.text)
                    .contentTransition(.numericText())
                    .animation(.snappy, value: store.restLabel)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if showsResume {
                    Text("Weiterlesen")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.accent)
                        .lineLimit(1)
                } else if !store.restLabel.isEmpty {
                    Text("\(percent) %")
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(Theme.text2)
                        .contentTransition(.numericText(value: Double(percent)))
                }
            }
            .padding(.horizontal, 16)
            .frame(height: 52)
            .frame(maxWidth: .infinity)
            .contentShape(Capsule())
            .glassEffect(.regular.interactive(), in: .capsule)
        }
        .buttonStyle(PressScaleButtonStyle(scale: showsResume ? 0.96 : 1))
        .allowsHitTesting(showsResume)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Gelesen")
        .accessibilityValue("\(percent) Prozent\(store.restLabel.isEmpty ? "" : ", \(store.restLabel)")")
        .accessibilityHint(showsResume ? "Springt zur gespeicherten Lesestelle" : "")
    }

    /// Wartende Einträge dieses Artikels: „Wartet auf Netz“, abgelehnte „Nicht gesendet“ (antippen sendet neu).
    @ViewBuilder private var pending: some View {
        let entries = waiting
        if !entries.isEmpty {
            let failed = entries.contains { $0.error != nil }
            Button {
                toasts.signal(.selection)
                if failed {
                    Task { await buffer.flush(retry: true) }
                } else {
                    toasts.show(buffer.summary)
                }
            } label: {
                Label(failed ? "Nicht gesendet" : "Wartet auf Netz", systemImage: failed ? "exclamationmark.icloud" : "icloud.slash")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(failed ? Theme.danger : Theme.warn)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 30)
                    .glassEffect(.regular.interactive(), in: .capsule)
            }
            .buttonStyle(PressScaleButtonStyle())
            .accessibilityHint(failed ? "Erneut senden" : buffer.summary)
            .transition(.opacity.combined(with: .scale(scale: 0.9)))
        }
    }
}

// MARK: Nach dem Lesen

/// Am Ende des Texts, als Glas-Tafel: „Gelesen“ mit „Fertig, weg“ und „Ingest entwerfen“ (Notiz
/// mit Volltext, dazu der Entwurf fürs Wiki), bis entschieden oder weggeklickt. Ohne Ingest-Dienst
/// (`drafts` falsch) heißt der Knopf „In den Vault“. „Nur in den Vault“ steht im Menü „Aktionen“.
@MainActor
struct ReaderDecisionBar: View {
    let fertig: Bool
    let vault: Bool
    /// Mit Ingest-Dienst: der zweite Knopf entwirft den Ingest.
    let drafts: Bool
    let busy: Set<String>
    let onFinish: () -> Void
    let onVault: (Bool) -> Void
    let onClose: () -> Void

    @State private var appeared = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.title2)
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(Theme.ok)
                    .symbolEffect(.bounce, value: appeared)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text("Gelesen")
                        .font(.headline)
                        .foregroundStyle(Theme.text)
                    Text("Wie geht es mit dem Text weiter?")
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                }
                Spacer(minLength: 4)
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.footnote.weight(.bold))
                        .foregroundStyle(Theme.text2)
                        .frame(width: 32, height: 32)
                        .contentShape(Circle())
                }
                .buttonStyle(PressScaleButtonStyle(scale: 0.85))
                .accessibilityLabel("Ausblenden")
            }
            HStack(spacing: 10) {
                if fertig {
                    Button(action: onFinish) {
                        Text("Fertig, weg")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.glass)
                    .disabled(busy.contains("fertig"))
                }
                if vault {
                    Button { onVault(true) } label: {
                        Text(drafts ? "Ingest entwerfen" : "In den Vault")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.glassProminent)
                    .disabled(busy.contains("vault"))
                    .accessibilityHint(drafts ? "Notiz mit Volltext in den Vault, Claude entwirft den Ingest fürs Wiki" : "Notiz mit Volltext in den Vault")
                }
            }
            .controlSize(.large)
            .tint(Theme.accent)
        }
        .padding(16)
        .glassPanel()
        .padding(.horizontal, 16)
        .padding(.top, 6)
        .padding(.bottom, 8)
        .frame(maxWidth: 560)
        .frame(maxWidth: .infinity)
        .onAppear { appeared = true }
    }
}

// MARK: Darstellung

/// „A−“ / „A+“ (Stufe 1…5), „Ohne Serifen“ und System · Hell · Nacht, gemerkt wie
/// `lesen-darstellung` im Web (Hell/Nacht gilt nur in der Leseansicht).
@MainActor
struct ReaderAppearancePanel: View {
    @Binding var level: Int
    @Binding var sans: Bool
    @Binding var theme: String

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                Button {
                    level = ReaderAppearance.clamp(level - 1)
                } label: {
                    Text("A−")
                        .font(.system(size: 15, weight: .semibold))
                        .frame(width: 48, height: 36)
                }
                .disabled(level <= ReaderAppearance.levels.lowerBound)
                .accessibilityLabel("Schrift kleiner")
                HStack(spacing: 6) {
                    ForEach(Array(ReaderAppearance.levels), id: \.self) { step in
                        Circle()
                            .fill(step <= level ? Theme.accent : Theme.lineStrong)
                            .frame(width: 7, height: 7)
                            .scaleEffect(step == level ? 1.3 : 1)
                    }
                }
                .frame(maxWidth: .infinity)
                .animation(Motion.bounce, value: level)
                .accessibilityElement()
                .accessibilityLabel("Schriftgröße")
                .accessibilityValue("Stufe \(level) von \(ReaderAppearance.levels.upperBound)")
                Button {
                    level = ReaderAppearance.clamp(level + 1)
                } label: {
                    Text("A+")
                        .font(.system(size: 19, weight: .semibold))
                        .frame(width: 48, height: 36)
                }
                .disabled(level >= ReaderAppearance.levels.upperBound)
                .accessibilityLabel("Schrift größer")
            }
            .buttonStyle(.glass)
            Picker("Farben", selection: $theme) {
                ForEach(ReaderAppearance.themes, id: \.id) { option in
                    Text(option.label).tag(option.id)
                }
            }
            .pickerStyle(.segmented)
            Toggle("Ohne Serifen", isOn: $sans)
                .tint(Theme.accent)
        }
        .padding(18)
        .frame(minWidth: 270)
        .sensoryFeedback(trigger: level) { old, new in new > old ? .increase : .decrease }
        .sensoryFeedback(.selection, trigger: sans)
        .sensoryFeedback(.selection, trigger: theme)
    }
}

// MARK: Stapel

/// Der Stapel mit den Bereichen, wie die Seitenleiste im Web.
@MainActor
struct ReaderStackSheet: View {
    let store: ReaderStore
    let sans: Bool
    let onOpenDoc: (ReaderStackEntry) -> Void
    let onOpenPath: (String) -> Void

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List { stack }
                .listStyle(.insetGrouped)
                .scrollContentBackground(.hidden)
                .background(Theme.bg)
                .navigationTitle("Stapel")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Fertig") { dismiss() }
                    }
                }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder private var stack: some View {
        if let model = store.model {
            Section {
                area("Sichten", count: model.counts.eingang, path: "/lesen/eingang", icon: "tray")
                area("Stapel", count: model.counts.stapel, path: "/lesen/stapel", icon: "books.vertical")
                area("Wissen", count: nil, path: "/wissen", icon: "brain")
            } header: {
                Text("Bereiche")
            }
            Section {
                if model.stack.isEmpty {
                    EmptyText("Leer.")
                        .listRowBackground(Theme.surface)
                }
                ForEach(model.stack) { entry in
                    Button {
                        if !entry.current { onOpenDoc(entry) }
                    } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(entry.displayTitle)
                                    .font(sans ? .body : .system(.body, design: .serif))
                                    .foregroundStyle(Theme.text)
                                    .multilineTextAlignment(.leading)
                                let meta = CockpitFormat.meta([entry.site, entry.rest])
                                if !meta.isEmpty {
                                    Text(meta)
                                        .font(.caption)
                                        .foregroundStyle(Theme.text2)
                                }
                            }
                            Spacer(minLength: 0)
                            if entry.current {
                                Text("Offen")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(Theme.accent)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .listRowBackground(entry.current ? Theme.accentSoft : Theme.surface)
                    .accessibilityAddTraits(entry.current ? .isSelected : [])
                }
            } header: {
                Text("Stapel")
            }
        }
    }

    private func area(_ title: String, count: Int?, path: String, icon: String) -> some View {
        Button {
            onOpenPath(path)
        } label: {
            HStack {
                Label(title, systemImage: icon)
                    .foregroundStyle(Theme.text)
                Spacer()
                if let count, count > 0 {
                    Text("\(count)")
                        .font(.subheadline.monospacedDigit())
                        .foregroundStyle(Theme.text2)
                        .contentTransition(.numericText(value: Double(count)))
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .listRowBackground(Theme.surface)
    }
}

// MARK: Platzhalter

/// Platzhalter in Form eines Artikels, nur solange es keinen gespeicherten Stand gibt.
struct ReaderSkeleton: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dim = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("Ein Titel für diesen Artikel, ungefähr so lang")
                    .font(.title.bold())
                Text("Quelle · Autor · 8 min")
                    .font(.footnote)
                ForEach(0..<6, id: \.self) { _ in
                    Text("Ein Absatz des Artikels, der gerade geladen wird, mit ein paar Zeilen Text darin, damit die Form stimmt.")
                        .font(.system(.body, design: .serif))
                }
            }
            .padding(20)
        }
        .redacted(reason: .placeholder)
        .opacity(dim ? 0.55 : 1)
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { dim = true }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Artikel wird geladen")
    }
}
