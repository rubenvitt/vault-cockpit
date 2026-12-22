import CockpitShared
import SwiftUI
import UIKit

/// Ein Baustein einer Antwort (`renderBlock` in src/fragen/ui.js). Text, Tabellen und Hinweise
/// zeichnet die Notizansicht; Vorschläge stehen gesammelt darunter (`AskProposals`).
@MainActor
struct AskBlockView: View {
    let block: AskBlock
    let isLocked: Bool
    let openNote: (String) -> Void
    let makeTasks: () -> Void

    @ScaledMetric private var tileWidth: CGFloat = 130

    var body: some View {
        switch block {
        case .note(let title, let blocks):
            titled(title) { NoteScreenBlocks(blocks: blocks, actions: Self.noteActions) }
        case .notes(let title, let items):
            titled(title) {
                lines(items) { item in
                    Button { if let path = item.path { openNote(path) } } label: { AskRow(title: name(item), detail: item.why) }
                        .buttonStyle(.plain)
                }
            }
        case .checklist(let title, let items, let done):
            titled(title) {
                lines(items) { item in
                    VStack(alignment: .leading, spacing: 0) {
                        Label { Text(verbatim: item.text ?? "") } icon: { InkCheck(isOn: false) }.padding(.vertical, 10)
                        if let path = item.path { AskNoteLink(title: CaptureText.noteLabel(path: path)) { openNote(path) }.font(.subheadline) }
                    }
                }
                if !done.isEmpty { Text("\(done.count) von \(items.count) als Aufgaben in Zunder").font(.footnote).foregroundStyle(Ink.muted).padding(.top, 8) }
                if done.count < items.count {
                    Button("Als Aufgaben in Zunder", action: makeTasks).buttonStyle(InkButton()).disabled(isLocked).padding(.top, 12)
                }
            }
        case .timeline(let title, let items):
            titled(title) {
                lines(items) { item in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: day(item.date ?? "")).font(Ink.mono).foregroundStyle(Ink.muted)
                        if let path = item.path { AskNoteLink(title: item.title ?? "") { openNote(path) } } else { Text(verbatim: item.title ?? "") }
                        if let text = item.text { Text(verbatim: text).font(.subheadline).foregroundStyle(Ink.ink2) }
                    }
                    .padding(.vertical, 10)
                }
            }
        case .stats(let items):
            LazyVGrid(columns: [GridItem(.adaptive(minimum: tileWidth), spacing: 8)], spacing: 8) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: item.label ?? "").font(.footnote).foregroundStyle(Ink.muted)
                        Text(verbatim: item.value ?? "").font(.title3.weight(.semibold).monospacedDigit())
                        if let hint = item.hint { Text(verbatim: hint).font(.footnote).foregroundStyle(Ink.muted) }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(Ink.line) }
                    .accessibilityElement(children: .combine)
                }
            }
        case .chart(let title, let unit, let bars):
            let top = max(bars.map { abs($0.value) }.max() ?? 0, .leastNonzeroMagnitude)
            titled(title) {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(Array(bars.enumerated()), id: \.offset) { _, bar in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(alignment: .firstTextBaseline) {
                                Text(verbatim: bar.label)
                                Spacer()
                                Text(verbatim: "\(number(bar.value))\(unit.map { " \($0)" } ?? "")").monospacedDigit()
                            }
                            .font(.subheadline)
                            LesenBar(value: abs(bar.value) / top, tint: Ink.ink)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                .padding(.top, 12)
            }
        case .quote(let text, let path, let source):
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: text).italic()
                if let path {
                    AskNoteLink(title: CaptureText.noteLabel(path: path)) { openNote(path) }.font(.subheadline)
                } else if let source {
                    Text(verbatim: source).font(.footnote).foregroundStyle(Ink.muted)
                }
            }
            .askMargin(Ink.lineStrong)
        case .proposal, .unknown:
            EmptyView()
        }
    }

    @ViewBuilder private func titled(_ title: String?, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let title { Text(verbatim: title).font(.headline).accessibilityAddTraits(.isHeader) }
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func lines(_ items: [AskItem], @ViewBuilder row: @escaping (AskItem) -> some View) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            InkLine()
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                row(item)
                InkLine()
            }
        }
    }

    private func name(_ item: AskItem) -> String {
        item.title ?? item.path.map { CaptureText.noteLabel(path: $0) } ?? ""
    }

    /// `2026-10-12` → „12.10.2026“, `2026-10` → „10.2026“; anderes bleibt.
    private func day(_ date: String) -> String {
        date.wholeMatch(of: #/\d{4}-\d{2}(-\d{2})?/#) == nil ? date : CockpitFormat.fullDay(date)
    }

    private func number(_ value: Double) -> String {
        value.formatted(.number.precision(.fractionLength(0...2)).locale(Locale(identifier: "de_DE")))
    }

    /// Nur Anzeige: Links gehen über `openURL`, abzuhaken gibt es nichts, Bilder kommen nicht vor.
    private static let noteActions = NoteScreenActions(
        canToggle: false, isBusy: { _ in false }, toggle: { _ in }, loadImage: { _ in nil }, openImage: { _ in }, openLink: { _ in },
        copy: { UIPasteboard.general.string = $0 }
    )
}

/// Alle Vorschläge einer Antwort: Haken davor, Zielpfad und Vorschau offen, ein Knopf für die Auswahl.
@MainActor
struct AskProposals: View {
    let answer: AskAnswer
    let turn: Int
    let store: AskThreadStore
    let openNote: (String) -> Void

    var body: some View {
        let proposals = answer.proposals
        if !proposals.isEmpty {
            let open = proposals.filter(\.proposal.isOpen).count
            let selected = store.selection(turn: turn).count
            InkSection(title: "Vorschläge", note: open > 0 ? "\(open) offen" : nil) {
                if open > 0 {
                    Text("Noch ist nichts geschrieben. In den Vault kommt nur, was du übernimmst.")
                        .font(.footnote)
                        .foregroundStyle(Ink.muted)
                        .padding(.vertical, 12)
                    InkLine()
                }
                ForEach(proposals, id: \.block) { item in
                    AskProposalRow(proposal: item.proposal, turn: turn, block: item.block, store: store) { openNote(answer.resolve($0)) }
                    InkLine()
                }
                if open > 0 {
                    Button { Task { await store.apply(turn: turn) } } label: {
                        if store.isActing { ProgressView() } else { Text("\(selected) übernehmen") }
                    }
                    .buttonStyle(InkButton(filled: true, wide: true))
                    .disabled(selected == 0 || store.isActing)
                    .padding(.top, 16)
                    .accessibilityHint("Schreibt die gewählten Vorschläge in den Vault")
                }
            }
        }
    }
}

@MainActor
private struct AskProposalRow: View {
    let proposal: AskProposal
    let turn: Int
    let block: Int
    let store: AskThreadStore
    let openNote: (String) -> Void

    /// nil = noch nicht angetippt: Offenes steht aufgeklappt da, denn es ist vorausgewählt.
    @State private var expansion: Bool?
    private var isExpanded: Bool { expansion ?? proposal.isOpen }

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            if proposal.isOpen {
                let isOn = store.isSelected(turn: turn, block: block)
                Button { store.toggle(turn: turn, block: block) } label: {
                    InkCheck(isOn: isOn).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.leading, -12)
                .accessibilityLabel("\(proposal.label): \(name)")
                .accessibilityAddTraits(isOn ? [.isToggle, .isSelected] : .isToggle)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: name).fontWeight(.medium)
                Text(verbatim: CockpitFormat.meta([proposal.label, place])).font(.footnote).foregroundStyle(Ink.muted)
                Text(verbatim: proposal.target).font(.footnote.monospaced()).foregroundStyle(Ink.muted)
                if let why = proposal.why, !why.isEmpty { Text(verbatim: why).font(.subheadline).foregroundStyle(Ink.ink2) }
                if let error = proposal.error, proposal.isOpen {
                    Label { Text(verbatim: "Nicht übernommen: \(error)") } icon: { Image(systemName: "exclamationmark.triangle") }
                        .font(.footnote)
                        .foregroundStyle(Ink.signal)
                }
                if isExpanded { preview.padding(.vertical, 8) }
                buttons
            }
            .padding(.top, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .foregroundStyle(proposal.dismissed == true ? Ink.muted : Ink.ink)
        .disabled(store.isActing)
    }

    private var name: String { CaptureText.noteLabel(path: proposal.target) }

    /// Wo in der Notiz; Ordner und Name stehen im Zielpfad.
    private var place: String? {
        switch proposal.action {
        case .append: proposal.heading.map { "unter „\($0)“" } ?? "am Ende der Notiz"
        case .create, .replace, .frontmatter: nil
        }
    }

    private var buttons: some View {
        FlowLayout(spacing: 20).callAsFunction {
            if proposal.applied != nil { Label("Übernommen", systemImage: "checkmark").frame(minHeight: 44) }
            if proposal.dismissed == true { Text("Verworfen").frame(minHeight: 44) }
            link(isExpanded ? "Zuklappen" : "Vorschau") { withAnimation(Ink.quick) { expansion = !isExpanded } }
                .accessibilityValue(isExpanded ? "aufgeklappt" : "zugeklappt")
            if let path = proposal.applied?.path ?? proposal.path { link("Notiz öffnen") { openNote(path) } }
            if proposal.isOpen { link("Verwerfen") { Task { await store.dismiss(turn: turn, block: block) } } }
        }
        .font(.subheadline)
    }

    private func link(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).underline(color: Ink.lineStrong).frame(minWidth: 44, minHeight: 44, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title), \(name)")
    }

    @ViewBuilder private var preview: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let before = proposal.before {
                part("Vorher", before, color: Ink.lineStrong).foregroundStyle(Ink.muted)
                part("Nachher", proposal.after, color: Ink.ink)
            } else {
                part("Neu", proposal.after, color: Ink.ink)
            }
        }
    }

    private func part(_ title: String, _ text: String, color: Color) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.footnote.weight(.medium)).foregroundStyle(Ink.muted)
            Text(verbatim: text).font(.footnote.monospaced()).textSelection(.enabled)
        }
        .askMargin(color)
        .accessibilityElement(children: .combine)
    }
}

private extension View {
    /// Senkrechte Linie am Rand, für Zitate und Vorschauen.
    func askMargin(_ color: Color) -> some View {
        padding(.leading, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .leading) { Rectangle().fill(color).frame(width: 1) }
    }
}
