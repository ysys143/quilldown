import SwiftUI
import WebKit

/// .hwp / .hwpx viewer. The same hwp.html / hwp.js as Android run in a WKWebView. The rhwp engine (WebAssembly) reads the
/// file inside the page and nothing leaves the machine. The file itself is never written.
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

    /// Read only: Cmd+S does nothing and closing never asks to save.
    @objc override func save(_ sender: Any?) {}
    override func updateChangeCount(_ change: NSDocument.ChangeType) {}

    override func makeWindowControllers() {
        let vc = HwpViewController(data: data, key: fileURL?.standardizedFileURL.path ?? "")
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
