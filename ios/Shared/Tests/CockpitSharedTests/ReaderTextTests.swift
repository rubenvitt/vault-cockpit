import Foundation
import XCTest
@testable import CockpitShared

/// Stellen im Lesetext (UTF-16 wie im Browser) und in der Anzeige eines Blocks, für die Lesestelle.
final class ReaderTextTests: XCTestCase {
    private func blocks() throws -> [ReaderBlock] {
        try JSONDecoder().decode(ReadingDocModel.self, from: try fixture("lesen-doc")).blocks
    }

    func testBlockIndex() throws {
        let blocks = try blocks()
        XCTAssertEqual(ReaderBlock.index(containing: 290, in: blocks), 10)
        XCTAssertEqual(ReaderBlock.index(containing: 286, in: blocks), 10)
        XCTAssertEqual(ReaderBlock.index(containing: 0, in: blocks), 0)
        XCTAssertNil(ReaderBlock.index(containing: 600, in: blocks))
    }

    func testDisplayOffsets() throws {
        let blocks = try blocks()
        // Tabellenzeile: der Tab zwischen den Zellen hat keine Länge im Lesetext.
        let row = blocks[13]
        XCTAssertEqual(row.displayText, "Woche\tGespeichert\tGelesen")
        XCTAssertEqual(row.documentOffset(atDisplay: 6), 382)
        XCTAssertEqual(row.displayOffset(atDocument: 382), 6)

        // Umbruch (<br>): hinter dem Umbruch geht es an derselben Stelle weiter.
        let last = blocks[15]
        XCTAssertEqual(last.displayText, "Zum Schluss: Weniger speichern, mehr lesen.\nOder wenigstens: den Stapel ignorieren sortieren.")
        XCTAssertEqual(last.documentOffset(atDisplay: 44), 452)
        XCTAssertEqual(last.displayOffset(atDocument: 452), 44)

        // Emoji zählt zwei UTF-16-Einheiten wie im Browser.
        XCTAssertEqual(blocks[8].documentOffset(atDisplay: 10), 260)
        XCTAssertEqual(blocks[8].documentOffset(atDisplay: 12), 262)
    }

    /// Zusammengefasster Leerraum: Läufe mit Lücke dazwischen zählen je ab ihrer eigenen `start`.
    func testCollapsedWhitespaceGaps() {
        let block = ReaderBlock(kind: .paragraph, start: 10, end: 27, runs: [
            ReaderRun(text: "Eins ", start: 10),
            ReaderRun(text: "zwei", start: 18, bold: true),
            ReaderRun(text: " drei", start: 22),
        ])
        XCTAssertEqual(block.documentOffset(atDisplay: 5), 18)
        XCTAssertEqual(block.displayOffset(atDocument: 16), 5)
        XCTAssertNil(block.displayOffset(atDocument: 28))
    }
}
