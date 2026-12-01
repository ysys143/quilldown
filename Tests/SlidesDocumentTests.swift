import XCTest
import WebKit
import SwiftUI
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
        func find(_ v: NSView) -> WKWebView? { if let w = v as? WKWebView { return w }; for c in v.subviews { if let w = find(c) { return w } }; return nil }
        let web = try XCTUnwrap(find(vc.view))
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
        // swipe mode: default is up/down, and the setting reaches the page
        let mode0 = try await web.evaluateJavaScript("QDSlides.swipeMode()") as? String
        XCTAssertEqual(mode0, "v")
        _ = try await web.evaluateJavaScript("QDSlides.setSwipe('b')")
        let mode1 = try await web.evaluateJavaScript("QDSlides.swipeMode()") as? String
        XCTAssertEqual(mode1, "b")
        _ = try await web.evaluateJavaScript("QDSlides.setSwipe('v')")
        // full screen: notes and the page pill step aside, and leaving brings them back
        _ = try await web.evaluateJavaScript("QDSlides.setFullscreen(true, true)")
        let fsNotes = try await web.evaluateJavaScript("getComputedStyle(document.getElementById('notes')).display") as? String
        XCTAssertEqual(fsNotes, "none")
        _ = try await web.evaluateJavaScript("QDSlides.setFullscreen(false, true)")
        let backNotes = try await web.evaluateJavaScript("getComputedStyle(document.getElementById('notes')).display") as? String
        XCTAssertEqual(backNotes, "flex")
        try await Task.sleep(nanoseconds: 300_000_000)
        // the gear is a native view over the page; it must be in the view tree and visible
        func hostingViews(_ v: NSView) -> [NSView] { (v.subviews.flatMap(hostingViews)) + (String(describing: type(of: v)).contains("Hosting") ? [v] : []) }
        let gear = hostingViews(vc.view).first { !$0.isHidden }
        XCTAssertNotNil(gear, "settings gear present in the slides window")
        let ctr = gear.map { vc.view.convert($0.bounds, from: $0) }
        if let r = ctr { XCTAssertGreaterThan(r.midX, vc.view.bounds.width * 0.8); XCTAssertLessThan(r.midY, vc.view.bounds.height * 0.3) }
        let snap = try await web.takeSnapshot(configuration: WKSnapshotConfiguration())
        let rep = NSBitmapImageRep(data: snap.tiffRepresentation!)!
        try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "/tmp/qd_slides_mac.png"))
    }
}

final class SettingsPanelSnapshotTests: XCTestCase {
    @MainActor
    func testSettingsPanelsRender() throws {
        let kinds: [(String, SettingsKind)] = [("text", .text), ("markdown", .markdown), ("slides", .slides)]
        for (name, kind) in kinds {
            let host = NSHostingView(rootView: SettingsPanel(kind: kind, pdf: nil, share: nil, close: {}))
            host.frame = NSRect(x: 0, y: 0, width: 300, height: 330)
            let win = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
            win.contentView = host
            host.layoutSubtreeIfNeeded()
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
            let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
            try png.write(to: URL(fileURLWithPath: "/tmp/qd_settings_\(name).png"))
            XCTAssertGreaterThan(png.count, 2000)
        }
    }
}
