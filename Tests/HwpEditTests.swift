import XCTest
import WebKit
@testable import Quilldown

/// Drives the real editor (hwp-edit.js) and the real WASM engine through the page, then reads the document text back.
final class HwpEditTests: XCTestCase {
    private var vc: HwpViewController!
    private var web: WKWebView!

    @MainActor
    override func setUp() async throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures/hello.hwp")
        vc = HwpViewController(data: try Data(contentsOf: url), key: "edit-test")
        let win = NSWindow(contentViewController: vc)
        win.setContentSize(NSSize(width: 900, height: 900))
        win.orderBack(nil)
        func find(_ v: NSView) -> WKWebView? { if let w = v as? WKWebView { return w }; for c in v.subviews { if let w = find(c) { return w } }; return nil }
        web = try XCTUnwrap(find(vc.view))
        var n = 0
        for _ in 0..<80 {
            try await Task.sleep(nanoseconds: 250_000_000)
            n = (try? await web.evaluateJavaScript("QDHwp.count()") as? Int) ?? 0
            if n > 0 { break }
        }
        XCTAssertEqual(n, 1)
        try await Task.sleep(nanoseconds: 300_000_000)
        _ = try await web.evaluateJavaScript("QDHwpEdit.setEdit(true)")
        _ = try await web.evaluateJavaScript("QDHwpEdit._setCaret({sec:0,para:0,off:0}, false)")
    }

    /// Document paragraphs as an array of strings.
    @MainActor
    private func paras() async throws -> [String] {
        let s = try await web.evaluateJavaScript("JSON.stringify(QDHwpEdit._text())") as? String ?? "[]"
        return try JSONDecoder().decode([String].self, from: Data(s.utf8))
    }

    @MainActor
    private func expectParas(_ exp: [String], _ msg: String = "", line: UInt = #line) async throws {
        let p = try await paras()
        XCTAssertEqual(p, exp, msg, line: line)
    }

    @MainActor
    private func run(_ js: String) async throws { _ = try await web.evaluateJavaScript(js) }

    private let original = "안녕하세요 Quilldown 한글 시험 문서"

    @MainActor
    func testTypeUndoRedo() async throws {
        try await expectParas([original])
        try await run("QDHwpEdit._typeText('AB')")
        try await expectParas(["AB" + original])
        // typing again at the caret is one undo step
        try await run("QDHwpEdit._typeText('C')")
        try await expectParas(["ABC" + original])
        try await run("QDHwpEdit.undo()")
        try await expectParas([original], "one undo reverts the whole typing run")
        try await run("QDHwpEdit.redo()")
        try await expectParas(["ABC" + original])
        let st = try await web.evaluateJavaScript("JSON.stringify(QDHwpEdit.state())") as? String ?? ""
        XCTAssertTrue(st.contains("\"dirty\":true"), st)
    }

    /// Korean composition: every update replaces the previous composing text. No duplicate or missing characters.
    @MainActor
    func testKoreanComposition() async throws {
        try await run("QDHwpEdit._setCaret({sec:0,para:0,off:0}, false)")
        try await run("QDHwpEdit._comp.start()")
        for step in ["ㅎ", "하", "한"] { try await run("QDHwpEdit._comp.update('\(step)')") }
        try await expectParas(["한" + original], "composing shows one syllable")
        try await run("QDHwpEdit._comp.end('한')")
        try await run("QDHwpEdit._comp.start()")
        for step in ["ㄱ", "글"] { try await run("QDHwpEdit._comp.update('\(step)')") }
        try await run("QDHwpEdit._comp.end('글')")
        try await expectParas(["한글" + original])
        let caret = try await web.evaluateJavaScript("QDHwpEdit._caret().off") as? Int
        XCTAssertEqual(caret, 2)
        // the whole composition is a single undo step per syllable run, and undoing leaves no stray text
        try await run("QDHwpEdit.undo()"); try await run("QDHwpEdit.undo()")
        try await expectParas([original])
    }

    /// Some IMEs (seen with CDP Input.insertText) send the committed text again as a plain insertText right after
    /// compositionend. It must not be typed twice.
    @MainActor
    func testCommittedTextEchoIsNotTypedTwice() async throws {
        try await run("QDHwpEdit._setCaret({sec:0,para:0,off:0}, false)")
        try await run("""
            (() => {
              const ta = document.getElementById('hwpInput');
              const fire = (type, init) => ta.dispatchEvent(init && init.inputType ? new InputEvent(type, init) : new CompositionEvent(type, init || {}));
              fire('compositionstart');
              ta.value = '글';
              fire('input', { inputType: 'insertCompositionText', data: '글', isComposing: true, bubbles: true });
              fire('compositionend', { data: '글', bubbles: true });
              fire('beforeinput', { inputType: 'insertText', data: '글', cancelable: true, bubbles: true });
              return 1;
            })()
            """)
        try await expectParas(["글" + original])
        // a different key right after a commit is still typed
        try await run("""
            document.getElementById('hwpInput').dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', cancelable: true, bubbles: true }))
            """)
        try await expectParas(["글x" + original])
    }

    @MainActor
    func testEnterBackspaceMerge() async throws {
        try await run("QDHwpEdit._setCaret({sec:0,para:0,off:5}, false)")
        try await run("QDHwpEdit._enter()")
        try await expectParas(["안녕하세요", " Quilldown 한글 시험 문서"])
        let v1 = try await web.evaluateJavaScript("QDHwpEdit._caret().para") as? Int
        XCTAssertEqual(v1, 1)
        try await run("QDHwpEdit._backspace()")   // at the start of paragraph 2: merge
        try await expectParas([original])
        let v2 = try await web.evaluateJavaScript("QDHwpEdit._caret().off") as? Int
        XCTAssertEqual(v2, 5)
        try await run("QDHwpEdit.undo()")
        try await expectParas(["안녕하세요", " Quilldown 한글 시험 문서"], "undo of the merge splits again")
        try await run("QDHwpEdit.undo()")
        try await expectParas([original])
    }

    @MainActor
    func testBackspaceDeleteAndSelection() async throws {
        try await run("QDHwpEdit._setCaret({sec:0,para:0,off:2}, false)")
        try await run("QDHwpEdit._backspace()")
        try await expectParas(["안하세요" + original.dropFirst(5)])
        try await run("QDHwpEdit._del()")
        try await expectParas(["안세요" + original.dropFirst(5)])
        // select a range across two paragraphs and delete it
        try await run("QDHwpEdit._setCaret({sec:0,para:0,off:3}, false)")
        try await run("QDHwpEdit._enter()")
        try await run("QDHwpEdit._setCaret({sec:0,para:0,off:1}, false)")
        try await run("QDHwpEdit._setCaret({sec:0,para:1,off:2}, true)")
        let picked = try await web.evaluateJavaScript("QDHwpEdit._selText()") as? String
        XCTAssertTrue(picked?.contains("\n") == true, "multi paragraph selection: \(picked ?? "nil")")
        try await run("QDHwpEdit._backspace()")
        let after = try await paras()
        XCTAssertEqual(after.count, 1, "range delete joined the paragraphs: \(after)")
        XCTAssertTrue(after[0].hasPrefix("안"), after[0])
    }

    @MainActor
    func testFormattingAndUndo() async throws {
        try await run("QDHwpEdit._setCaret({sec:0,para:0,off:0}, false)")
        try await run("QDHwpEdit._setCaret({sec:0,para:0,off:5}, true)")
        try await run("QDHwpEdit.toggle('bold')")
        try await run("QDHwpEdit.bumpSize(4)")
        var st = try await web.evaluateJavaScript("JSON.stringify(QDHwpEdit.state())") as? String ?? ""
        XCTAssertTrue(st.contains("\"bold\":true"), st)
        XCTAssertTrue(st.contains("\"fontSize\":1400"), st)
        try await run("QDHwpEdit.align('center')")
        let al = try await web.evaluateJavaScript("JSON.parse(QDHwp.internals.doc().getParaPropertiesAt(0,0)).alignment") as? String
        XCTAssertEqual(al, "center")
        try await run("QDHwpEdit.undo()"); try await run("QDHwpEdit.undo()"); try await run("QDHwpEdit.undo()")
        st = try await web.evaluateJavaScript("JSON.stringify(QDHwpEdit.state())") as? String ?? ""
        XCTAssertTrue(st.contains("\"bold\":false"), st)
        XCTAssertTrue(st.contains("\"fontSize\":1000"), st)
        let al2 = try await web.evaluateJavaScript("JSON.parse(QDHwp.internals.doc().getParaPropertiesAt(0,0)).alignment") as? String
        XCTAssertNotEqual(al2, "center")
    }

    /// The drawn page shows the edit, so the SVG must be refreshed after typing.
    @MainActor
    func testPageIsRedrawnAfterEdit() async throws {
        try await run("QDHwpEdit._typeText('ZZZ')")
        try await Task.sleep(nanoseconds: 400_000_000)
        let svg = try await web.evaluateJavaScript("document.querySelector('.page .sv svg')?.textContent ?? ''") as? String ?? ""
        XCTAssertTrue(svg.filter { !$0.isWhitespace }.contains("ZZZ안녕"), String(svg.prefix(80)))
        let carets = try await web.evaluateJavaScript("document.querySelectorAll('.page .ov .caret').length") as? Int
        XCTAssertEqual(carets, 1)
    }
}
