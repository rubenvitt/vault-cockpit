import CockpitShared
import SwiftUI

/// Seitlich wischen blättert; senkrecht bleibt Scrollen. `next`: nach links gewischt.
@MainActor
enum WeekSwipe {
    static func gesture(enabled: Bool, previous: @escaping () -> Void, next: @escaping () -> Void) -> some Gesture {
        DragGesture(minimumDistance: 30)
            .onEnded { value in
                let dx = value.translation.width
                let dy = value.translation.height
                guard enabled, abs(dx) > 80, abs(dx) > abs(dy) * 2 else { return }
                if dx < 0 { next() } else { previous() }
            }
    }
}

/// „Stand von …“, solange der gezeigte Stand aus dem Zwischenspeicher kommt (ohne Netz wie das
/// Banner im Web „Offline, Stand von ….“); darunter ein Fehler beim Neuladen.
struct LoadStatusView: View {
    let state: LoadState
    /// Es wird überhaupt ein Stand gezeigt (sonst sagt der leere Bildschirm, was los ist).
    let hasModel: Bool

    var body: some View {
        Group {
            if hasModel, state.isStale, let updated = state.lastUpdated, !state.isRefreshing || Self.isOld(updated) {
                Label(Self.staleText(updated, offline: state.isOffline), systemImage: state.isOffline ? "wifi.slash" : "clock.arrow.circlepath")
                    .font(.footnote)
                    .foregroundStyle(Theme.warn)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.warnSoft, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
                    .transition(.opacity)
            }
            if hasModel, let error = state.error, !error.isOffline, !error.isUnauthorized {
                ProblemText(error.message)
            }
        }
    }

    /// Gespeicherter Stand älter als eine Minute: „Stand von …“ auch während des Ladens zeigen.
    static func isOld(_ date: Date) -> Bool {
        Date.now.timeIntervalSince(date) > 60
    }

    /// „Stand von Sa 24.10. 14:27“, ohne Netz „Offline, Stand von Sa 24.10. 14:27.“
    static func staleText(_ date: Date, offline: Bool) -> String {
        offline ? "Offline, Stand von \(CockpitFormat.savedAt(date))." : "Stand von \(CockpitFormat.savedAt(date))"
    }
}

/// Nichts gespeichert und das Laden schlug fehl: Grund und „Erneut versuchen“.
struct LoadFailedView: View {
    let title: String
    let error: CockpitError
    let retry: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: error.isOffline ? "wifi.slash" : "exclamationmark.triangle")
        } description: {
            Text(error.message)
        } actions: {
            Button("Erneut versuchen", action: retry)
                .buttonStyle(.borderedProminent)
                .tint(Theme.accent)
        }
    }
}

/// Platzhalter aus Karten mit Zeilen, nur solange es gar keinen gespeicherten Stand gibt.
struct WeekSkeleton: View {
    /// VoiceOver: was gerade lädt.
    let label: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dim = false

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ForEach(0..<4, id: \.self) { index in
                VStack(alignment: .leading, spacing: 10) {
                    Text("Abschnitt der Woche")
                        .font(.headline)
                    ForEach(0..<(index == 0 ? 2 : 3), id: \.self) { _ in
                        HStack(spacing: 12) {
                            Circle().frame(width: 24, height: 24)
                            Text("Eine Aufgabe dieser Woche, ungefähr so lang")
                        }
                    }
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
            }
        }
        .redacted(reason: .placeholder)
        .opacity(dim ? 0.55 : 1)
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { dim = true }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
    }
}

extension View {
    /// Fläche wie `section` im Web, ohne Überschrift (Leer- und Fehlertexte, Kennzahlen).
    func cardStyle(padding: CGFloat = 16) -> some View {
        self
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous)
                    .strokeBorder(Theme.line)
            }
    }
}
