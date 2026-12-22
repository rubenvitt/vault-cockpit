import CockpitShared
import SwiftUI

/// Ein Tipp nimmt auf, der nächste beendet. Mit `block` landet der Text im Feld des Bogens,
/// sonst in der Schnelleingabe.
@MainActor
struct MicButton: View {
    let dictation: DictationStore
    var block: String?
    /// Erst beim Tippen, weil der Entwurf dann angelegt wird.
    var draft: () -> String? = { nil }

    @Environment(AppModel.self) private var model

    private var isOn: Bool { dictation.isRecording(block: block) }

    var body: some View {
        Button {
            if !isOn, model.nowPlaying?.isPlaying == true { model.nowPlaying?.toggle() }
            Task { await dictation.toggle(draftID: isOn ? nil : draft(), blockID: block) }
        } label: {
            Group {
                if dictation.transcribing != nil, !isOn {
                    ProgressView()
                } else {
                    Image(systemName: isOn ? "stop.fill" : "mic")
                }
            }
            .font(.body.weight(.medium))
            .foregroundStyle(isOn ? Ink.paper : Ink.ink)
            .frame(width: 46, height: 46)
            .background(isOn ? Ink.signal : .clear, in: RoundedRectangle(cornerRadius: 6))
            .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(isOn ? Ink.signal : Ink.lineStrong) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(dictation.recording != nil && !isOn)
        .accessibilityLabel(isOn ? "Aufnahme beenden" : "Sprechen")
        .sensoryFeedback(.impact, trigger: isOn)
    }
}

/// Alles, was gerade zwischen Mund und Ziel unterwegs ist: laufende Aufnahme, Gesprochenes mit
/// Bedenkzeit, Aufnahmen ohne Text. Steht über der Schnelleingabe.
@MainActor
struct SpokenStrip: View {
    let dictation: DictationStore
    let capture: CaptureStore

    @State private var deleting: DictationStore.Recording?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let recording = dictation.recording {
                HStack(spacing: 8) {
                    Circle().fill(Ink.signal).frame(width: 8, height: 8)
                    Text("Aufnahme")
                    Text(recording.created, style: .timer).monospacedDigit()
                }
                .font(.subheadline)
                .padding(.vertical, 8)
                .accessibilityElement(children: .combine)
            }
            ForEach(capture.held) { held($0) }
            if let error = dictation.error {
                Text(verbatim: error).font(.footnote).foregroundStyle(Ink.signal).padding(.vertical, 6)
            }
            ForEach(dictation.pending.filter { $0.id != dictation.transcribing && $0.id != dictation.recording?.id }) { failed($0) }
        }
        .foregroundStyle(Ink.ink)
        .animation(Ink.quick, value: capture.held)
        .confirmationDialog("Aufnahme löschen?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { item in
            Button("Löschen", role: .destructive) { dictation.remove(item) }
        } message: { _ in
            Text("Aus ihr ist noch kein Text entstanden.")
        }
    }

    /// Ziel sichtbar und mit einem Tipp änderbar; ohne Tipp geht der Eintrag von selbst raus.
    private func held(_ entry: CaptureOutbox.Entry) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: CapturePlace.text(entry.text, for: .note))
                .font(.callout)
                .lineLimit(4)
            HStack(spacing: 6) {
                ForEach(CapturePlace.allCases, id: \.self) { place in
                    InkChip(text: place.title, isOn: entry.place == place) { capture.move(entry, to: place) }
                }
                Spacer(minLength: 0)
                Button {
                    capture.discard(entry)
                } label: {
                    Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Verwerfen")
            }
        }
        .padding(.vertical, 10)
        .overlay(alignment: .bottom) { InkLine() }
    }

    private func failed(_ item: DictationStore.Recording) -> some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Aufnahme von \(CockpitFormat.savedAt(item.created))").font(.subheadline)
                if let error = item.error { Text(verbatim: error).font(.footnote).foregroundStyle(Ink.muted) }
            }
            Spacer(minLength: 0)
            Button("Nochmal") { Task { await dictation.retry(item) } }
                .font(.subheadline.weight(.medium))
                .frame(minHeight: 44)
            Button {
                deleting = item
            } label: {
                Image(systemName: "trash").frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Aufnahme löschen")
        }
        .buttonStyle(.plain)
        .padding(.vertical, 6)
        .overlay(alignment: .bottom) { InkLine() }
    }
}
