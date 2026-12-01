import XCTest
import WebKit
@testable import Quilldown

/// The format dock above the keyboard: pressing its buttons changes the document through the engine.
final class HwpFormatDockTests: XCTestCase {
    private var vc: HwpViewController!
    private var web: WKWebView!

    @MainActor
    override func setUp() async throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures/hello.hwp")
        vc = HwpViewController(data: try Data(contentsOf: url), key: "dock-test")
        let win = NSWindow(contentViewController: vc)
        win.setContentSize(NSSize(width: 900, height: 900))
        win.orderBack(nil)
        func find(_ v: NSView) -> WKWebView? { if let w = v as? WKWebView { return w }; for c in v.subviews { if let w = find(c) { return w } }; return nil }
        web = try XCTUnwrap(find(vc.view))
        for _ in 0..<80 {
            try await Task.sleep(nanoseconds: 250_000_000)
            if ((try? await web.evaluateJavaScript("QDHwp.count()") as? Int) ?? 0) > 0 { break }
        }
        try await Task.sleep(nanoseconds: 300_000_000)
    }

    @MainActor private func run(_ js: String) async throws { _ = try await web.evaluateJavaScript(js) }
    @MainActor private func str(_ js: String) async throws -> String {
        let v = try await web.evaluateJavaScript(js)
        return v.map { "\($0)" } ?? ""
    }

    @MainActor
    func testDockAppearsOnlyWhileEditing() async throws {
        let off = try await str("getComputedStyle(document.getElementById('fmt')).display")
        XCTAssertEqual(off, "none")
        try await run("QDHwpEdit.setEdit(true)")
        let on = try await str("getComputedStyle(document.getElementById('fmt')).display")
        XCTAssertEqual(on, "flex")
        try await run("QDHwpEdit.setEdit(false)")
        let off2 = try await str("getComputedStyle(document.getElementById('fmt')).display")
        XCTAssertEqual(off2, "none")
    }

    @MainActor
    func testButtonsFormatTheSelection() async throws {
        try await run("QDHwpEdit.setEdit(true)")
        try await run("QDHwpEdit._setCaret({sec:0,para:0,off:0}, false); QDHwpEdit._setCaret({sec:0,para:0,off:5}, true)")
        let prop = "JSON.parse(QDHwp.internals.doc().getCharPropertiesAt(0,0,2))"
        // bold
        try await run("document.getElementById('fB').click()")
        let bold = try await str("\(prop).bold")
        XCTAssertEqual(bold, "1")
        let lit = try await str("document.getElementById('fB').classList.contains('on')")
        XCTAssertEqual(lit, "1", "bold button shows it is on")
        // size: 10pt + 2 clicks of A+ = 12pt
        try await run("document.getElementById('fPlus').click(); document.getElementById('fPlus').click()")
        let size = try await str("\(prop).fontSize")
        XCTAssertEqual(size, "1200")
        let shown = try await str("document.getElementById('szVal').textContent")
        XCTAssertEqual(shown, "12")
        // color from the popover
        try await run("document.getElementById('clrBtn').click()")
        let open = try await str("document.getElementById('clrPop').classList.contains('open')")
        XCTAssertEqual(open, "1")
        try await run("document.querySelector('#clrPop button[data-c=\"#d32f2f\"]').click()")
        let color = try await str("\(prop).textColor")
        XCTAssertEqual(color.lowercased(), "#d32f2f")
        let closed = try await str("document.getElementById('clrPop').classList.contains('open')")
        XCTAssertEqual(closed, "0", "popover closes after a pick")
        // italic and underline
        try await run("document.getElementById('fI').click(); document.getElementById('fU').click()")
        let ital = try await str("\(prop).italic"), under = try await str("\(prop).underline")
        XCTAssertEqual(ital, "1"); XCTAssertEqual(under, "1")
        // the text outside the selection is untouched
        let outside = try await str("JSON.parse(QDHwp.internals.doc().getCharPropertiesAt(0,0,10)).bold")
        XCTAssertEqual(outside, "0")
        // one undo reverts the last format step
        try await run("QDHwpEdit.undo()")
        let under2 = try await str("\(prop).underline")
        XCTAssertEqual(under2, "0")
    }

    @MainActor
    func testAlignmentCyclesThroughFourValues() async throws {
        try await run("QDHwpEdit.setEdit(true)")
        try await run("QDHwpEdit._setCaret({sec:0,para:0,off:3}, false)")
        let al = "JSON.parse(QDHwp.internals.doc().getParaPropertiesAt(0,0)).alignment"
        var seen: [String] = []
        for _ in 0..<4 {
            try await run("document.getElementById('alignBtn').click()")
            seen.append(try await str(al))
        }
        XCTAssertEqual(seen, ["left", "center", "right", "justify"], "\(seen)")
    }

    /// Pressing a dock button must not take focus from the text input, or the soft keyboard would close.
    @MainActor
    func testDockKeepsTheInputFocused() async throws {
        try await run("QDHwpEdit.setEdit(true)")
        try await run("document.getElementById('hwpInput').focus()")
        let prevented = try await str("""
            (() => { const e = new PointerEvent('pointerdown', { bubbles: true, cancelable: true });
                     document.getElementById('fB').dispatchEvent(e); return e.defaultPrevented; })()
            """)
        XCTAssertEqual(prevented, "1")
        let m = try await str("""
            (() => { const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
                     document.getElementById('alignBtn').dispatchEvent(e); return e.defaultPrevented; })()
            """)
        XCTAssertEqual(m, "1")
    }
}
