import CockpitShared
import SwiftUI

/// Ein Baustein des Bogens: Claude liefert nur Daten, die App zeichnet sie. Vorschläge sind
/// gestrichelt, bis jemand sie bestätigt oder ändert.
@MainActor
struct SheetBlockView: View {
    let block: SheetBlock
    let sheet: DaySheet
    let store: SheetStore
    let dictation: DictationStore
    /// Bei `ownFirst`: Vorschläge sind aufgeklappt.
    @State private var showsSuggestions = false

    private var answer: SheetAnswer { store.answer(block, in: sheet) }
    private var isSuggested: Bool { !answer.confirmed }

    /// Eine Wahl lässt die eigenen Worte daneben stehen.
    private func set(_ value: SheetValue) {
        var next = value
        next.remark = answer.value.remark
        store.set(next, for: block, in: sheet)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: block.question).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                if !block.reason.isEmpty { Text(verbatim: block.reason).font(.subheadline).foregroundStyle(Ink.muted) }
            }
            control
            if block.takesRemark { remark }
            if block.suggestion != nil, isSuggested {
                Button("Vorschlag übernehmen") { set(answer.value) }
                    .buttonStyle(InkButton())
            }
        }
        .foregroundStyle(Ink.ink)
        .padding(.vertical, 22)
        .overlay(alignment: .bottom) { InkLine() }
        .animation(Ink.quick, value: answer)
    }

    @ViewBuilder private var control: some View {
        switch block.kind {
        case .timeslot: timeslot
        case .sort: sort
        case .choice: choice
        case .checks: checks
        case .compare: compare
        case .scale: scale
        case .text: text(prompt: "Antwort")
        }
    }

    // MARK: Zeitfenster

    private var timeslot: some View {
        let value = answer.value
        return VStack(alignment: .leading, spacing: 12) {
            DayAxis(events: sheet.events, slot: value.none == true ? nil : value.from.flatMap { from in value.to.map { (from, $0) } }, isSuggested: isSuggested)
            ForEach(block.options) { option in
                row(option, isOn: value.none != true && value.task == option.id, isRound: true) {
                    set(SheetValue(from: value.from ?? "09:00", to: value.to ?? "10:30", task: option.id))
                }
            }
            row(SheetOption(id: "none", text: "Keine Flamme"), isOn: value.none == true, isRound: true) { set(SheetValue(none: true)) }
            if value.none != true {
                HStack(spacing: 12) {
                    time("Von", value.from ?? "09:00") { from in
                        // Die Länge bleibt, wenn der Anfang wandert.
                        let length = max(15, Clock.minutes(value.to ?? "10:30") - Clock.minutes(value.from ?? "09:00"))
                        let start = min(Clock.minutes(from), 23 * 60 + 44)
                        set(SheetValue(from: Clock.text(start), to: Clock.text(min(start + length, 24 * 60 - 1)), task: value.task ?? block.options.first?.id))
                    }
                    time("Bis", value.to ?? "10:30") { to in
                        // Ein Ende vor dem Anfang schiebt den Anfang mit; ein leeres Fenster gibt es nicht.
                        let end = max(Clock.minutes(to), 15), start = Clock.minutes(value.from ?? "09:00")
                        set(SheetValue(from: Clock.text(start < end ? start : max(0, end - 60)), to: Clock.text(end), task: value.task ?? block.options.first?.id))
                    }
                }
            }
        }
    }

    private func time(_ label: String, _ value: String, change: @escaping (String) -> Void) -> some View {
        DatePicker(label, selection: Binding(get: { Clock.date(value) }, set: { change(Clock.text($0)) }), displayedComponents: .hourAndMinute)
            .font(.subheadline)
            .fixedSize()
    }

    // MARK: Verteilen

    private var sort: some View {
        let buckets = answer.value.buckets ?? [:]
        let first = block.buckets.first?.id ?? ""
        let place = { (id: String) in block.buckets.first { buckets[$0.id]?.contains(id) == true }?.id }
        // Heute steht oben, in der Reihenfolge des Tages.
        let ordered = first == "today" ? buckets[first] ?? [] : []
        let rows = ordered.compactMap { block.option($0) } + block.options.filter { !ordered.contains($0.id) }
        return VStack(alignment: .leading, spacing: 0) {
            ForEach(rows) { option in
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .top, spacing: 8) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: ordered.firstIndex(of: option.id).map { "\($0 + 1). \(option.text)" } ?? option.text)
                                .strikethrough(place(option.id) == "drop")
                            hint(option)
                        }
                        Spacer(minLength: 0)
                        if let index = ordered.firstIndex(of: option.id), index > 0 {
                            Button {
                                var next = buckets
                                next[first]?.swapAt(index, index - 1)
                                set(SheetValue(buckets: next))
                            } label: {
                                Image(systemName: "arrow.up").frame(width: 44, height: 32).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(option.text) früher")
                        }
                    }
                    FlowLayout(spacing: 6) {
                        ForEach(block.buckets.filter { option.barred?.contains($0.id) != true }) { bucket in
                            InkChip(text: bucket.text, isOn: place(option.id) == bucket.id, isSuggested: isSuggested) {
                                var next = buckets.mapValues { $0.filter { $0 != option.id } }
                                next[bucket.id, default: []].append(option.id)
                                set(SheetValue(buckets: next))
                            }
                        }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel(option.text)
                }
                .padding(.vertical, 12)
                if option.id != rows.last?.id { InkLine() }
            }
        }
    }

    // MARK: Auswahl

    @ViewBuilder private var choice: some View {
        if block.ownFirst {
            // Eigener Satz zuerst; Vorschläge nur, wenn jemand danach fragt oder schon einen gewählt hat.
            VStack(alignment: .leading, spacing: 4) {
                text(prompt: "Dein Satz")
                if showsSuggestions || answer.value.option != nil {
                    ForEach(block.options) { option in
                        row(option, isOn: answer.value.option == option.id, isRound: true) { set(SheetValue(option: option.id)) }
                    }
                } else if !block.options.isEmpty {
                    Button("Vorschläge zeigen") { showsSuggestions = true }
                        .buttonStyle(InkButton())
                        .padding(.top, 8)
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(block.options) { option in
                    row(option, isOn: answer.value.option == option.id, isRound: true) { set(SheetValue(option: option.id)) }
                }
                text(prompt: block.placeholder ?? "Etwas anderes")
            }
        }
    }

    private var checks: some View {
        let chosen = answer.value.options ?? []
        return VStack(alignment: .leading, spacing: 4) {
            ForEach(block.options) { option in
                row(option, isOn: chosen.contains(option.id), isRound: false) {
                    set(SheetValue(options: chosen.contains(option.id) ? chosen.filter { $0 != option.id } : chosen + [option.id]))
                }
            }
        }
    }

    private func row(_ option: SheetOption, isOn: Bool, isRound: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 12) {
                InkCheck(isOn: isOn, isRound: isRound, isSuggested: isSuggested).padding(.top, 1)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: option.text).fontWeight(isOn ? .medium : .regular)
                    hint(option)
                }
                Spacer(minLength: 0)
            }
            .multilineTextAlignment(.leading)
            .padding(.vertical, 11)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }

    @ViewBuilder private func hint(_ option: SheetOption) -> some View {
        if let hint = option.hint, !hint.isEmpty { Text(verbatim: hint).font(.footnote).foregroundStyle(Ink.muted) }
    }

    // MARK: Vergleich, Skala, Text

    private var compare: some View {
        let items = answer.value.items ?? [:]
        return VStack(alignment: .leading, spacing: 0) {
            ForEach(block.options) { option in
                VStack(alignment: .leading, spacing: 8) {
                    Text(verbatim: option.text)
                    hint(option)
                    HStack(spacing: 6) {
                        ForEach(block.buckets) { bucket in
                            InkChip(text: bucket.text, isOn: items[option.id] == bucket.id, isSuggested: isSuggested) {
                                var next = items
                                next[option.id] = bucket.id
                                set(SheetValue(items: next))
                            }
                        }
                    }
                }
                .padding(.vertical, 12)
                if option.id != block.options.last?.id { InkLine() }
            }
        }
    }

    private var scale: some View {
        FlowLayout(spacing: 6) {
            ForEach(Array(block.min...max(block.min, block.max)), id: \.self) { number in
                InkChip(text: "\(number)", isOn: answer.value.number == number, isSuggested: isSuggested) { set(SheetValue(number: number)) }
            }
        }
    }

    /// Freitext zu jeder Frage: ändert nichts an der Wahl und bestätigt keinen Vorschlag.
    private var remark: some View {
        TextField(block.takesItems ? "Weitere Punkte, je Zeile einer (optional)" : "Eigene Worte (optional)", text: Binding(
            get: { answer.value.remark ?? "" },
            set: { new in
                guard new != (answer.value.remark ?? "") else { return }
                var next = answer.value
                next.remark = new
                store.set(next, confirmed: answer.confirmed, for: block, in: sheet)
            }
        ), axis: .vertical)
        .lineLimit(1...6)
        .padding(12)
        .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(Ink.line) }
        .accessibilityLabel(block.takesItems ? "Weitere Punkte zu: \(block.question)" : "Eigene Worte zu: \(block.question)")
    }

    private func text(prompt: String) -> some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField(prompt, text: Binding(
                get: { answer.value.text ?? "" },
                set: { new in
                    guard new != (answer.value.text ?? "") else { return }
                    let isEmpty = new.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    store.set(SheetValue(text: new), confirmed: !isEmpty, for: block, in: sheet)
                }
            ), axis: .vertical)
            .lineLimit(1...8)
            .padding(12)
            .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(Ink.lineStrong) }
            .accessibilityLabel(block.question)
            MicButton(dictation: dictation, block: block.id) { store.openDraft(for: sheet) }
        }
    }
}

/// Der Tag als Linie von 6 bis 23 Uhr: Termine als Kästen, die Flamme gefüllt.
struct DayAxis: View {
    let events: [SheetEvent]
    var slot: (from: String, to: String)?
    var isSuggested = false
    /// Strich für „jetzt“.
    var now: Date?

    private static let start = 6 * 60, end = 23 * 60

    var body: some View {
        GeometryReader { geometry in
            let x = { (minutes: Int) in geometry.size.width * CGFloat(min(max(minutes, Self.start), Self.end) - Self.start) / CGFloat(Self.end - Self.start) }
            ZStack(alignment: .topLeading) {
                Rectangle().fill(Ink.lineStrong).frame(height: 1).offset(y: 14)
                ForEach(events.filter { !$0.allDay }) { event in
                    let from = Clock.minutes(event.from ?? ""), to = Clock.minutes(event.to ?? "")
                    RoundedRectangle(cornerRadius: 2).fill(Ink.paper)
                        .overlay { RoundedRectangle(cornerRadius: 2).strokeBorder(Ink.ink) }
                        .frame(width: max(4, x(to) - x(from)), height: 20)
                        .offset(x: x(from), y: 4)
                }
                if let slot {
                    RoundedRectangle(cornerRadius: 2).fill(isSuggested ? Ink.paper : Ink.ink)
                        .overlay { RoundedRectangle(cornerRadius: 2).strokeBorder(Ink.ink, style: StrokeStyle(lineWidth: 1, dash: isSuggested ? [4, 3] : [])) }
                        .frame(width: max(4, x(Clock.minutes(slot.to)) - x(Clock.minutes(slot.from))), height: 28)
                        .offset(x: x(Clock.minutes(slot.from)))
                }
                if let now {
                    Rectangle().fill(Ink.signal).frame(width: 1, height: 32).offset(x: x(Clock.minutes(Clock.text(now))), y: -2)
                }
                ForEach([6, 12, 18, 23], id: \.self) { hour in
                    Text("\(hour)").font(.caption.monospacedDigit()).foregroundStyle(Ink.muted)
                        .frame(width: 24, alignment: hour == 6 ? .leading : hour == 23 ? .trailing : .center)
                        .offset(x: x(hour * 60) - (hour == 6 ? 0 : hour == 23 ? 24 : 12), y: 32)
                }
            }
        }
        .frame(height: 50)
        .accessibilityHidden(true)
    }
}

/// `HH:MM` ohne Zeitzone, wie der Server sie schickt.
enum Clock {
    static func minutes(_ text: String) -> Int {
        let parts = text.split(separator: ":").compactMap { Int($0) }
        return parts.count == 2 ? parts[0] * 60 + parts[1] : 0
    }

    static func text(_ minutes: Int) -> String { String(format: "%02d:%02d", minutes / 60, minutes % 60) }

    static func text(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return text((parts.hour ?? 0) * 60 + (parts.minute ?? 0))
    }

    static func date(_ text: String) -> Date {
        let value = minutes(text)
        return Calendar.current.date(bySettingHour: value / 60, minute: value % 60, second: 0, of: .now) ?? .now
    }
}
