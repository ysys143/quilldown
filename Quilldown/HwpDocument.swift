import SwiftUI
import WebKit

/// .hwp / .hwpx viewer and simple editor. The same hwp.html / hwp.js as Android run in a WKWebView. The rhwp engine
/// (WebAssembly) reads the file inside the page and nothing leaves the machine. Edits are only ever written to a
/// "<name>-qd" copy next to the file; the file itself is never written.
@objc(HwpDocument)
final class HwpDocument: NSDocument {
    private var data = Data()

    override class var autosavesInPlace: Bool { false }
    override class func canConcurrentlyReadDocuments(ofType typeName: String) -> Bool { false }

    override func read(from data: Data, ofType typeName: String) throws {
        // .hwp is an OLE2 container (D0 CF 11 E0); .hwpx is a zip ("PK").
        let ole = data.starts(with: [0xD0, 0xCF, 0x11, 0xE0]), zip = data.starts(with: [0x50, 0x4B])
        guard ole || zip else {
            throw NSError(domain: "Quilldown", code: 1, userInfo: [NSLocalizedDescriptionKey: "This is not a Hangul (.hwp / .hwpx) document."])
        }
        self.data = data
    }

    override func data(ofType typeName: String) throws -> Data { data }

    private(set) weak var viewController: HwpViewController?

    /// Cmd+S writes the "-qd" copy, never the original.
    @objc override func save(_ sender: Any?) { viewController?.saveNow(completion: nil) }
    override func updateChangeCount(_ change: NSDocument.ChangeType) {}
    override var isDocumentEdited: Bool { viewController?.dirty ?? false }

    /// Closing with edits that are not in the copy asks first. (Edits are never lost without a question.)
    override func canClose(withDelegate delegate: Any, shouldClose shouldCloseSelector: Selector?, contextInfo: UnsafeMutableRawPointer?) {
        func answer(_ yes: Bool) {
            guard let sel = shouldCloseSelector else { return }
            let obj = delegate as AnyObject
            typealias Fn = @convention(c) (AnyObject, Selector, AnyObject, Bool, UnsafeMutableRawPointer?) -> Void
            unsafeBitCast(obj.method(for: sel), to: Fn.self)(obj, sel, self, yes, contextInfo)
        }
        guard let vc = viewController, vc.dirty else { answer(true); return }
        if vc.autoSave { vc.saveNow { ok in answer(ok) }; return }   // auto-save is on: write the pending change, then close
        let alert = NSAlert()
        alert.messageText = "Save a copy before closing?"
        alert.informativeText = "Your changes are not in the original file. They can be saved as a copy named \(vc.copyFileName ?? "-qd") next to it."
        alert.addButton(withTitle: "Save Copy")
        alert.addButton(withTitle: "Discard Changes")
        alert.addButton(withTitle: "Cancel")
        let finish: (NSApplication.ModalResponse) -> Void = { r in
            switch r {
            case .alertFirstButtonReturn: vc.saveNow { ok in answer(ok) }
            case .alertSecondButtonReturn: answer(true)
            default: answer(false)
            }
        }
        if let w = windowForSheet { alert.beginSheetModal(for: w, completionHandler: finish) } else { finish(alert.runModal()) }
    }

    override func makeWindowControllers() {
        let vc = HwpViewController(data: data, key: fileURL?.standardizedFileURL.path ?? "")
        vc.document = self
        viewController = vc
        let window = NSWindow(contentViewController: vc)
        window.setContentSize(NSSize(width: 900, height: 900))
        window.styleMask.formUnion([.titled, .closable, .miniaturizable, .resizable])
        window.titlebarAppearsTransparent = true
        window.backgroundColor = QD.canvasNS
        window.center()
        window.setFrameAutosaveName("HwpDocument")
        addWindowController(NSWindowController(window: window))
    }
}

/// Serves the bundled page (qd://local/hwp.html, rhwp.js, rhwp_bg.wasm) and the open document (qd://local/doc.hwp).
/// A custom scheme is used because ES modules and fetch() do not work from file:// in WKWebView.
final class HwpSchemeHandler: NSObject, WKURLSchemeHandler {
    let data: Data
    let base: URL
    init(data: Data, base: URL) { self.data = data; self.base = base }

    static func mime(_ ext: String) -> String {
        switch ext { case "html": return "text/html; charset=utf-8"; case "js": return "application/javascript; charset=utf-8"
        case "wasm": return "application/wasm"; default: return "application/octet-stream" }
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { task.didFailWithError(URLError(.badURL)); return }
        let name = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        var body: Data?, type = "application/octet-stream"
        if name == "doc.hwp" { body = data }
        else {
            let rel = name.isEmpty ? "hwp.html" : name
            // only files directly inside the bundled hwp folder
            if !rel.contains("/"), !rel.contains("..") { body = try? Data(contentsOf: base.appendingPathComponent(rel)); type = Self.mime((rel as NSString).pathExtension) }
        }
        guard let body else { task.didFailWithError(URLError(.fileDoesNotExist)); return }
        let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                   headerFields: ["Content-Type": type, "Content-Length": String(body.count), "Cache-Control": "no-store"])!
        task.didReceive(resp); task.didReceive(body); task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

final class HwpViewController: NSViewController, WKScriptMessageHandler, WKNavigationDelegate {
    private let key: String
    private let web: WKWebView
    private static let prefsKey = "hwpPrefs"
    weak var document: HwpDocument?
    private(set) var dirty = false
    private var saveBuffer = Data()
    private var saveExt = "hwp"
    private var saveManual = false

    var autoSave: Bool { (UserDefaults.standard.dictionary(forKey: Self.prefsKey) as? [String: String] ?? [:])["auto"] == "1" }

    /// "<name>-qd.<ext>" next to the file. A file that already ends in "-qd" is its own copy.
    private func copyURL(ext: String) -> URL? {
        guard let url = document?.fileURL else { return nil }
        let base = url.deletingPathExtension().lastPathComponent
        if base.hasSuffix("-qd"), url.pathExtension.lowercased() == ext { return url }
        return url.deletingLastPathComponent().appendingPathComponent((base.hasSuffix("-qd") ? base : base + "-qd") + "." + ext)
    }
    var copyFileName: String? { copyURL(ext: (document?.fileURL?.pathExtension.lowercased() == "hwpx") ? "hwpx" : "hwp")?.lastPathComponent }

    /// Asks the page to write the copy; [completion] gets whether it is safe to go on (written, or nothing to write).
    /// The page decides what is unsaved, so a save right after typing never skips on a stale flag.
    func saveNow(completion: ((Bool) -> Void)?) {
        web.callAsyncJavaScript("return await QDHwpEdit.save(true);", arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let v): completion?((v as? Bool) ?? false)
            case .failure(let e): NSLog("Hwp save failed: %@", String(describing: e)); completion?(false)
            }
        }
    }

    private func finishSave(_ ok: Bool, where name: String? = nil) {
        web.evaluateJavaScript("QDHwpEdit.saveResult(\(ok), \(name.map { "'\($0.replacingOccurrences(of: "'", with: "\\'"))'" } ?? "null"))", completionHandler: nil)
    }

    init(data: Data, key: String) {
        self.key = key
        let cfg = WKWebViewConfiguration()
        if let base = Bundle.main.resourceURL?.appendingPathComponent("hwp") {
            cfg.setURLSchemeHandler(HwpSchemeHandler(data: data, base: base), forURLScheme: "qd")
        }
        let prefs = UserDefaults.standard.dictionary(forKey: Self.prefsKey) as? [String: String] ?? [:]
        let json = (try? JSONSerialization.data(withJSONObject: prefs)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        // The page talks to the app through window.QD, the same shape as the Android bridge.
        let script = WKUserScript(source: """
            window.__qdMac = true;
            window.__prefs = \(json);
            window.QD = {
              getPref: k => (window.__prefs[k] === undefined ? '' : window.__prefs[k]),
              setPref: (k, v) => { window.__prefs[k] = v; window.webkit.messageHandlers.qd.postMessage({type: 'pref', k: k, v: v}); },
              pageChanged: (i, n) => {},
              edited: d => { window.webkit.messageHandlers.qd.postMessage({type: 'edited', v: d}); },
              saveBegin: ext => { window.webkit.messageHandlers.qd.postMessage({type: 'saveBegin', ext: ext}); },
              saveChunk: b => { window.webkit.messageHandlers.qd.postMessage({type: 'saveChunk', b: b}); },
              saveEnd: manual => { window.webkit.messageHandlers.qd.postMessage({type: 'saveEnd', manual: manual}); },
              toast: t => { window.webkit.messageHandlers.qd.postMessage({type: 'toast', v: t}); }
            };
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        cfg.userContentController.addUserScript(script)
        web = DropWKWebView(frame: .zero, configuration: cfg)
        super.init(nibName: nil, bundle: nil)
        cfg.userContentController.add(self, name: "qd")
        web.navigationDelegate = self
    }

    required init?(coder: NSCoder) { fatalError() }

    private let gearHost = NSHostingView(rootView: HwpGear())
    private var gearBottom: [NSLayoutConstraint] = []
    private var gearTop: [NSLayoutConstraint] = []

    override func loadView() {
        web.setValue(false, forKey: "drawsBackground")
        let container = NSView()
        web.translatesAutoresizingMaskIntoConstraints = false
        gearHost.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(web)
        container.addSubview(gearHost)
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: container.leadingAnchor), web.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            web.topAnchor.constraint(equalTo: container.topAnchor), web.bottomAnchor.constraint(equalTo: container.bottomAnchor),
        ])
        gearBottom = [gearHost.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -18),
                      gearHost.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -18)]
        gearTop = [gearHost.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -12),
                   gearHost.topAnchor.constraint(equalTo: container.topAnchor, constant: 38)]
        view = container
        applyGearPlacement()
        NotificationCenter.default.addObserver(forName: UserDefaults.didChangeNotification, object: nil, queue: .main) { [weak self] _ in
            self?.applyGearPlacement()
        }
        NotificationCenter.default.addObserver(forName: .hwpAutoSaveChanged, object: nil, queue: .main) { [weak self] n in
            if let on = n.object as? Bool { self?.web.evaluateJavaScript("QDHwpEdit.setAuto(\(on))", completionHandler: nil) }
        }
        NotificationCenter.default.addObserver(forName: NSApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.web.evaluateJavaScript("QDHwpEdit.flush()", completionHandler: nil)
        }
        preferredContentSize = NSSize(width: 900, height: 900)
        web.load(URLRequest(url: URL(string: "qd://local/hwp.html")!))
    }

    private func applyGearPlacement() {
        let hidden = UserDefaults.standard.bool(forKey: ChromePrefs.hiddenKey)
        NSLayoutConstraint.deactivate(hidden ? gearBottom : gearTop)
        NSLayoutConstraint.activate(hidden ? gearTop : gearBottom)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let dark = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        web.evaluateJavaScript("document.documentElement.classList.toggle('dark', \(dark))", completionHandler: nil)
        webView.callAsyncJavaScript("QDHwp.open({url: '/doc.hwp', key: key})", arguments: ["key": key], in: nil, in: .page) { _ in }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "edited":
            dirty = (body["v"] as? Bool) ?? false
            document?.windowControllers.first?.setDocumentEdited(dirty)
            return
        case "saveBegin":
            saveBuffer = Data(); saveExt = (body["ext"] as? String) == "hwpx" ? "hwpx" : "hwp"
            return
        case "saveChunk":
            if let b = body["b"] as? String, let d = Data(base64Encoded: b) { saveBuffer.append(d) }
            return
        case "saveEnd":
            guard let dest = copyURL(ext: saveExt) else {
                web.evaluateJavaScript("QDHwp.internals.native.toast('Could not save: this document has no file location')", completionHandler: nil)
                finishSave(false); return
            }
            do {
                try saveBuffer.write(to: dest, options: .atomic)
                saveBuffer = Data()
                finishSave(true, where: dest.lastPathComponent)
                if (body["manual"] as? Bool) == true { web.evaluateJavaScript("QDHwp.internals.native.toast('Saved \(dest.lastPathComponent.replacingOccurrences(of: "'", with: ""))')", completionHandler: nil) }
            } catch {
                saveBuffer = Data()
                web.evaluateJavaScript("QDHwp.internals.native.toast('Could not save the copy')", completionHandler: nil)
                finishSave(false)
            }
            return
        default: break
        }
        if type == "pref", let k = body["k"] as? String, let v = body["v"] as? String {
            var prefs = UserDefaults.standard.dictionary(forKey: Self.prefsKey) as? [String: String] ?? [:]
            prefs[k] = v
            UserDefaults.standard.set(prefs, forKey: Self.prefsKey)
        }
    }

    deinit { NotificationCenter.default.removeObserver(self); web.configuration.userContentController.removeScriptMessageHandler(forName: "qd") }
}

/// The HWP window's gear: floating in the lower right, small when the floating button is hidden.
struct HwpGear: View {
    @AppStorage(ChromePrefs.hiddenKey) private var hidden = false
    var body: some View {
        Group {
            if hidden { BarGear(kind: .hwp) } else { FloatingGear(kind: .hwp) }
        }
        .fixedSize()
    }
}

extension Notification.Name { static let hwpAutoSaveChanged = Notification.Name("hwpAutoSaveChanged") }
