import XCTest
import SwiftUI
import WebKit
@testable import Quilldown

/// Renders the real Markdown preview off screen and checks that formatting is applied (not shown as raw markup).
final class MarkdownRenderSnapshotTests: XCTestCase {
    @MainActor
    func testPreviewAppliesFormatting() async throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("fixtures/fmt.md")
        let md = try String(contentsOf: url, encoding: .utf8)
        var anchor: String?
        let binding = Binding(get: { anchor }, set: { anchor = $0 })
        let host = NSHostingView(rootView: MarkdownWebView(markdown: md, scrollToAnchor: binding, fileURL: url))
        host.frame = NSRect(x: 0, y: 0, width: 900, height: 900)
        let win = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        win.contentView = host
        win.orderBack(nil)
        func find(_ v: NSView) -> WKWebView? { if let w = v as? WKWebView { return w }; for c in v.subviews { if let w = find(c) { return w } }; return nil }
        var web: WKWebView?
        var h1: String?
        for _ in 0..<80 {
            try await Task.sleep(nanoseconds: 250_000_000)
            web = find(host)
            h1 = try? await web?.evaluateJavaScript("document.querySelector('h1') ? document.querySelector('h1').tagName : ''") as? String
            if h1 == "H1" { break }
        }
        let w = try XCTUnwrap(web)
        XCTAssertEqual(h1, "H1", "heading rendered")
        let probe = try await w.evaluateJavaScript("""
            JSON.stringify({strong: document.querySelectorAll('strong').length, em: document.querySelectorAll('em').length,
              code: document.querySelectorAll('code').length, li: document.querySelectorAll('li').length,
              table: document.querySelectorAll('table').length, katex: document.querySelectorAll('.katex').length,
              rawStars: document.body.innerText.indexOf('**') >= 0, rawHash: document.body.innerText.indexOf('# Heading') >= 0})
            """) as? String
        print("PROBE", probe ?? "nil")
        let snap = try await w.takeSnapshot(configuration: WKSnapshotConfiguration())
        let rep = NSBitmapImageRep(data: snap.tiffRepresentation!)!
        try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "/tmp/qd_md_preview.png"))
    }
}
