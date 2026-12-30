@testable import CockpitShared
import XCTest

final class GlanceTests: XCTestCase {
    private var berlin: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Berlin")!
        return calendar
    }

    private func at(_ text: String) -> Date { CockpitFormat.date(from: text)! }

    private func day() throws -> SheetDay {
        try JSONDecoder().decode(SheetDay.self, from: json(#"""
        {"date":"2026-02-10","today":"2026-02-10","free":false,"goal":"Regal steht","week":"2026-W07",
         "tasks":[{"id":"1","title":"Bretter messen","status":"open","flame":false,"running":false},{"id":"2","title":"Regal bauen","status":"open","flame":true,"running":false}],
         "done":[],"events":[{"title":"Chor","date":"2026-02-10","allDay":false,"from":"09:00","to":"10:00"},{"title":"Zahnarzt","date":"2026-02-10","allDay":false,"from":"15:00","to":"15:30"}],
         "upcoming":[{"title":"Markt","date":"2026-02-11","allDay":false,"from":"08:00","to":"09:00"}],"sources":{},"busy":[],"reviewHour":18,
         "compass":{"flight":{"path":"p/Flug 2026.md","title":"Flug 2026","course":"Ruhe","startsOn":null},
                    "storm":{"path":"p/Feuersturm 2026-Q1.md","title":"Feuersturm 2026-Q1","label":"2026-Q1","direction":"Zweimal laufen","upwinds":["Erster Lauf"],"number":6,"weeks":12,"startsOn":null}}}
        """#))
    }

    func testCompassGivesStormWeekAndDirectionOnlyInTheSameWeek() throws {
        let day = try day()
        XCTAssertEqual(day.compass?.summary, "Flug 2026 → 2026-Q1 · Woche 6 von 12")
        let now = at("2026-02-10T10:30:00+01:00")
        let glance = Glance(day: day, savedAt: now, now: now, calendar: berlin)
        XCTAssertEqual(glance.stormWeek, "W6/12")
        XCTAssertEqual(glance.direction, "Zweimal laufen")
        XCTAssertNil(Glance(day: day, savedAt: now, now: at("2026-02-16T07:00:00+01:00"), calendar: berlin).stormWeek, "neue Woche")
    }

    func testStormThatStartsSoonSaysWhen() throws {
        let storm = try JSONDecoder().decode(PhoenixCompass.Storm.self, from: json(#"{"path":"x.md","title":"Feuersturm 2027-Q1","label":"2027-Q1","direction":null,"upwinds":[],"number":null,"weeks":12,"startsOn":"2027-01-04"}"#))
        XCTAssertEqual(storm.when, "beginnt am 4.1.")
        XCTAssertNil(storm.short)
    }

    func testShowsFlameAndNextEvent() throws {
        let now = at("2026-02-10T10:30:00+01:00")
        let glance = Glance(day: try day(), savedAt: now, now: now, calendar: berlin)
        XCTAssertEqual(glance.task, "Regal bauen")
        XCTAssertEqual(glance.event?.title, "Zahnarzt")
        XCTAssertEqual(glance.goal, "Regal steht")
        XCTAssertNil(glance.asOf)
    }

    func testStaleDayKeepsGoalAndEventsButNoTasks() throws {
        let saved = at("2026-02-10T22:00:00+01:00")
        let next = Glance(day: try day(), savedAt: saved, now: at("2026-02-11T07:00:00+01:00"), calendar: berlin)
        XCTAssertNil(next.task)
        XCTAssertEqual(next.event?.title, "Markt")
        XCTAssertEqual(next.goal, "Regal steht")
        XCTAssertEqual(next.asOf, saved)
        XCTAssertNil(Glance(day: try day(), savedAt: saved, now: at("2026-02-16T07:00:00+01:00"), calendar: berlin).goal, "neue Woche")
    }

    func testMomentsCoverEventEndsAndMidnight() throws {
        let moments = Glance.moments(day: try day(), now: at("2026-02-10T10:30:00+01:00"), calendar: berlin)
        XCTAssertEqual(moments, [at("2026-02-10T10:30:00+01:00"), at("2026-02-10T11:30:01+01:00"), at("2026-02-10T15:30:00+01:00"), at("2026-02-11T00:00:00+01:00")])
    }

    func testLoaderFallsBackToTheLastStateAndForgetsAfterLogout() async throws {
        let body = json(#"{"date":"2026-02-10","today":"2026-02-10","free":false,"goal":"Regal steht","week":"2026-W07","tasks":[],"done":[],"events":[],"upcoming":[],"sources":{},"busy":[],"reviewHour":18}"#)
        let transport = FakeTransport { _ in (200, body) }
        let snapshots = SnapshotStore(directory: try temporaryDirectory())
        let loader = GlanceLoader(api: CockpitAPI(baseURL: URL(string: "https://vault.test")!, token: "t", transport: transport), snapshots: snapshots)
        let saved = at("2026-02-10T08:00:00+01:00")
        _ = await loader.load(now: saved)
        transport.respond { _ in throw URLError(.notConnectedToInternet) }
        let cached = await loader.load()
        XCTAssertEqual(cached.day?.goal, "Regal steht")
        XCTAssertEqual(cached.savedAt, saved)
        let out = await GlanceLoader(api: nil, snapshots: snapshots).load()
        XCTAssertNil(out.day)
        XCTAssertNil(snapshots.load("blatt"))
    }
}
