import Foundation
import XCTest
@testable import WatchLink

@MainActor
final class MemoStoreTests: XCTestCase {
    final class Recorder: MemoRecorder {
        var failure: Error?
        func start(recordingTo file: URL) async throws {
            if let failure { throw failure }
            try Data("ton".utf8).write(to: file)
        }
        func stop() {}
    }

    final class Courier: MemoCourier {
        var isReady = true
        var underway: Set<String> = []
        var sent: [String] = []
        func send(_ file: URL, memo: SpokenMemo) {
            XCTAssertTrue(FileManager.default.fileExists(atPath: file.path()))
            sent.append(memo.id)
            underway.insert(memo.id)
        }
    }

    struct Broken: LocalizedError { var errorDescription: String? { "kaputt" } }

    private let recorder = Recorder()
    private let courier = Courier()
    private var clock = Date(timeIntervalSince1970: 1_800_000_000.25)

    private func makeStore(_ directory: URL, limit: TimeInterval = 600) -> MemoStore {
        MemoStore(recorder: recorder, courier: courier, directory: directory, limit: limit, now: { self.clock })
    }

    private func folder() -> URL {
        let url = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        return url
    }

    func testRecordingStaysUntilItIsOnThePhone() async throws {
        let store = makeStore(folder())
        await store.toggle()
        let memo = try XCTUnwrap(store.recording)
        clock += 3
        await store.toggle()
        XCTAssertEqual(courier.sent, [memo.id])
        XCTAssertEqual(store.status, .sending)

        courier.underway = []
        store.transferred(memo, error: Broken())
        XCTAssertEqual(store.waiting, [memo])
        store.sendWaiting()
        XCTAssertEqual(courier.sent, [memo.id, memo.id], "nach einem Fehler noch einmal")
        store.sendWaiting()
        XCTAssertEqual(courier.sent.count, 2, "schon unterwegs")

        store.transferred(memo, error: nil)
        XCTAssertTrue(store.waiting.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.file(memo).path()))
        XCTAssertEqual(store.status, .arrived)
        store.received(MemoReceipt(id: "fremd", text: "anderes"))
        XCTAssertEqual(store.status, .arrived)
        store.received(MemoReceipt(id: memo.id, text: "Milch kaufen"))
        XCTAssertEqual(store.status, .understood("Milch kaufen"))
    }

    func testRestartFindsWhatWasLeftAndWaitsForTheLink() async throws {
        let directory = folder()
        let first = makeStore(directory)
        courier.isReady = false
        await first.begin()
        let memo = try XCTUnwrap(first.recording)
        clock += 2
        first.finish()
        XCTAssertTrue(courier.sent.isEmpty)

        let again = makeStore(directory)
        XCTAssertEqual(again.waiting, [memo])
        courier.isReady = true
        again.sendWaiting()
        XCTAssertEqual(courier.sent, [memo.id])
    }

    func testRunningRecordingIsNotSent() async {
        let store = makeStore(folder())
        await store.begin()
        store.sendWaiting()
        XCTAssertTrue(courier.sent.isEmpty)
        XCTAssertTrue(store.waiting.isEmpty)
        let memo = store.recording
        await store.begin()
        XCTAssertEqual(store.recording, memo, "eine laufende geht weiter")
    }

    func testAccidentalTapAndFailureLeaveNothing() async {
        let store = makeStore(folder())
        await store.begin()
        clock += 0.2
        store.finish()
        XCTAssertTrue(courier.sent.isEmpty)
        XCTAssertNil(store.status)
        recorder.failure = Broken()
        await store.begin()
        XCTAssertNil(store.recording)
        XCTAssertEqual(store.error, "kaputt")
    }

    func testForgottenRecordingEndsByItself() async throws {
        let store = makeStore(folder(), limit: 0.05)
        await store.begin()
        clock += 1
        for _ in 0..<100 where store.recording != nil { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertNil(store.recording)
        XCTAssertEqual(courier.sent.count, 1)
    }

    func testMessagesSurviveTheTrip() {
        let memo = SpokenMemo(created: clock)
        XCTAssertEqual(SpokenMemo(metadata: memo.metadata), memo)
        XCTAssertNil(SpokenMemo(metadata: ["id": "../../boese", "created": 1.0]), "die ID wird zum Dateinamen")
        XCTAssertNil(SpokenMemo(metadata: nil))
        for receipt in [MemoReceipt(id: "a", text: "Hallo"), MemoReceipt(id: "a", problem: "Nichts verstanden.")] {
            XCTAssertEqual(MemoReceipt(userInfo: receipt.userInfo), receipt)
        }
    }
}
