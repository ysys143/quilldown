import XCTest
import WebKit
@testable import Quilldown

final class SlidesDocumentTests: XCTestCase {
    private func fixture() throws -> Data {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("fixtures/deck.pptx")
        return try Data(contentsOf: url)
    }

    func testRejectsLegacyPpt() {
        let doc = SlidesDocument()
        XCTAssertThrowsError(try doc.read(from: Data([0xD0, 0xCF, 0x11, 0xE0]), ofType: "com.microsoft.powerpoint.ppt"))
    }

    /// Loads the real viewer page, opens the deck, and checks slides, notes and the notes toggle through the page itself.
    @MainActor
    func testOpensDeckShowsNotesAndSnapshots() async throws {
        let vc = SlidesViewController(data: try fixture(), key: "test-deck")
        let win = NSWindow(contentViewController: vc)
        win.setContentSize(NSSize(width: 1100, height: 760))
        win.orderBack(nil)
        let web = try XCTUnwrap(vc.view as? WKWebView)
        var count = 0
        for _ in 0..<60 {
            try await Task.sleep(nanoseconds: 250_000_000)
            count = (try? await web.evaluateJavaScript("QDSlides.count()") as? Int) ?? 0
            if count > 0 { break }
        }
        XCTAssertEqual(count, 3)
        let notes = try await web.evaluateJavaScript("document.getElementById('notesText').textContent") as? String
        XCTAssertTrue(notes?.contains("Speaker notes for slide 1") == true, "notes: \(notes ?? "nil")")
        // hide notes, then show again
        _ = try await web.evaluateJavaScript("QDSlides.setNotes(false)")
        let hidden = try await web.evaluateJavaScript("getComputedStyle(document.getElementById('notes')).display") as? String
        XCTAssertEqual(hidden, "none")
        _ = try await web.evaluateJavaScript("QDSlides.setNotes(true)")
        // full screen: notes and the page pill step aside, and leaving brings them back
        _ = try await web.evaluateJavaScript("QDSlides.setFullscreen(true, true)")
        let fsNotes = try await web.evaluateJavaScript("getComputedStyle(document.getElementById('notes')).display") as? String
        XCTAssertEqual(fsNotes, "none")
        _ = try await web.evaluateJavaScript("QDSlides.setFullscreen(false, true)")
        let backNotes = try await web.evaluateJavaScript("getComputedStyle(document.getElementById('notes')).display") as? String
        XCTAssertEqual(backNotes, "flex")
        try await Task.sleep(nanoseconds: 300_000_000)
        let snap = try await web.takeSnapshot(configuration: WKSnapshotConfiguration())
        let rep = NSBitmapImageRep(data: snap.tiffRepresentation!)!
        try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "/tmp/qd_slides_mac.png"))
    }
}
