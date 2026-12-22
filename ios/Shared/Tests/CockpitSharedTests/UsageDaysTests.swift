import XCTest
@testable import CockpitShared

final class UsageDaysTests: XCTestCase {
    func testCountsEachDayOnceWithinSevenDays() throws {
        let suite = "usage-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let usage = UsageDays(defaults: defaults)
        let now = Date(timeIntervalSince1970: 1_792_000_000)
        func ago(_ days: Int) -> Date { Calendar.current.date(byAdding: .day, value: -days, to: now)! }
        for days in [30, 7, 6, 1, 0, 0] { usage.note(.seen, on: ago(days)) }
        usage.note(.planned, on: now)
        XCTAssertEqual(usage.count(.seen, until: now), 3)
        XCTAssertEqual(usage.count(.planned, until: now), 1)
        XCTAssertEqual(defaults.stringArray(forKey: "usage.seen")?.count, 4, "älter als vier Wochen fällt weg")
    }
}
