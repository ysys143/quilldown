import XCTest
import SwiftUI
@testable import Quilldown

/// Renders the in-place editor off screen (no screen-capture permission needed) and checks the column geometry.
final class EditorPageSnapshotTests: XCTestCase {
    @MainActor
    func testPageStyleEditorSnapshotAndColumn() throws {
        let md = "# Field notes\n\nReading and editing share one page. The text keeps its width, size and position when you start typing, so the page you were reading is the page you edit.\n\n## Why it matters\n\nA split view moves the preview sideways. Here nothing moves; only the markup characters appear, in a quiet gray.\n\n> A quiet quote.\n\n- one\n- two with **bold** and `code`\n"
        for (name, appearance) in [("light", NSAppearance.Name.aqua), ("dark", NSAppearance.Name.darkAqua)] {
            var text = md
            let binding = Binding(get: { text }, set: { text = $0 })
            let host = NSHostingView(rootView: MarkdownEditorView(text: binding, syncCoordinator: nil, pageStyle: true))
            host.frame = NSRect(x: 0, y: 0, width: 1000, height: 640)
            host.appearance = NSAppearance(named: appearance)
            let win = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
            win.contentView = host
            win.appearance = NSAppearance(named: appearance)
            host.layoutSubtreeIfNeeded()
            RunLoop.current.run(until: Date().addingTimeInterval(0.8))
            host.layoutSubtreeIfNeeded()
            if name == "light" {
                let sv = try XCTUnwrap(host.subviews.compactMap { $0 as? NSScrollView }.first ?? findScrollView(host))
                let tv = try XCTUnwrap(sv.documentView as? NSTextView)
                // Column is 720 wide, centered: (1000 - 720) / 2 = 140 on each side (minus the scroller).
                let inset = tv.textContainerInset.width
                XCTAssertEqual(inset, (sv.contentSize.width - 720) / 2, accuracy: 1)
            }
            let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
            try png.write(to: URL(fileURLWithPath: "/tmp/qd_editor_page_\(name).png"))
            XCTAssertGreaterThan(png.count, 5000)
        }
    }

    private func findScrollView(_ v: NSView) -> NSScrollView? {
        if let s = v as? NSScrollView { return s }
        for c in v.subviews { if let f = findScrollView(c) { return f } }
        return nil
    }
}
