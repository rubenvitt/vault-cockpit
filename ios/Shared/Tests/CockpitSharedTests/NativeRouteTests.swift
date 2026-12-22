import Foundation
import XCTest
@testable import CockpitShared

final class NativeRouteTests: XCTestCase {
    /// Mittwoch, 14. Oktober 2026 (KW 42).
    private let now = Date(timeIntervalSince1970: 1_791_979_200)

    private func route(_ path: String) -> NativeRoute? { NativeRoute(webPath: path, now: now) }

    func testCurrentWeekLeadsToToday() {
        for path in ["/", "/?woche=", "/?woche=2026-W42", "/rueckblick", "/rueckblick?woche=2026-W42", "/planen", "/planen?woche=2026-W42#flamme", "/planen?q=&bereich=&aus="] {
            XCTAssertEqual(route(path), .today(), path)
        }
        XCTAssertEqual(route("/?erfassen=1"), .today(focusCapture: true))
        XCTAssertEqual(NativeRoute(url: URL(string: "https://vault.test")!), .today())
        XCTAssertEqual(NativeRoute(url: URL(string: "https://vault.test/rueckblick")!), .today())
    }

    func testOtherPagesAreNotNative() {
        for path in ["/?woche=2026-W41", "/rueckblick?woche=2026-W41", "/planen?woche=2026-W43", "/planen?woche=2026-W42&aus=t1", "/planen?q=Steuer", "/planen?bereich=a1",
                     "/lesen", "/notiz?pfad=inbox%2Fa.md", "/graph", "/einstellungen", "/planen/x", "//evil.test/", "rueckblick"] {
            XCTAssertNil(route(path), path)
        }
    }

    func testWeekIDFollowsISO8601() throws {
        for (day, week) in [("2026-10-12", "2026-W42"), ("2026-10-18", "2026-W42"), ("2027-01-03", "2026-W53"), ("2027-01-04", "2027-W01")] {
            XCTAssertEqual(NativeRoute.weekID(try XCTUnwrap(CockpitFormat.day(from: day, in: .current))), week, day)
        }
    }
}

final class WeekFormatTests: XCTestCase {
    func testInlineMarkdownDropsWikilinks() {
        XCTAssertEqual(CockpitFormat.inlineMarkdown("**Workshop** mit [[Folien]] und [[Kunde A|Kunde]]."), "**Workshop** mit Folien und Kunde.")
        XCTAssertEqual(CockpitFormat.inlineMarkdown("offen [[ohne Ende"), "offen [[ohne Ende")
    }

    func testObsidianURL() {
        XCTAssertEqual(CockpitFormat.obsidianURL(path: "phoenix/Feuer W3.md", vault: "RNotes")?.absoluteString, "obsidian://open?vault=RNotes&file=phoenix%2FFeuer%20W3")
        XCTAssertNil(CockpitFormat.obsidianURL(path: "a.md", vault: nil))
        XCTAssertNil(CockpitFormat.obsidianURL(path: "a.md", vault: ""))
    }

    func testNotePath() {
        XCTAssertEqual(CockpitFormat.notePath("inbox/2026-10-24 1427 - Web & Cockpit.md"), "/notiz?pfad=inbox%2F2026-10-24%201427%20-%20Web%20%26%20Cockpit.md")
    }

    func testMetaAndSavedAt() throws {
        XCTAssertEqual(CockpitFormat.meta(["VCP-47", nil, "", "Fr 16.10."]), "VCP-47 · Fr 16.10.")
        let berlin = try XCTUnwrap(TimeZone(identifier: "Europe/Berlin"))
        let date = try XCTUnwrap(CockpitFormat.date(from: "2026-10-24T12:27:00Z"))
        XCTAssertEqual(CockpitFormat.savedAt(date, timeZone: berlin), "Sa 24.10. 14:27")
    }

    func testCalendarToday() throws {
        let model = try JSONDecoder().decode(WeekModel.self, from: try fixture("woche"))
        let calendar = try XCTUnwrap(model.calendar.value)
        XCTAssertEqual(calendar.todayIndex, 2)
    }
}
