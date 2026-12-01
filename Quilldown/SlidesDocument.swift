import SwiftUI
import WebKit

/// .pptx viewer. The same slides.html / slides.js as Android run in a WKWebView; the deck is read in the page with
/// JSZip and nothing leaves the machine. The file itself is never written.
@objc(SlidesDocument)
final class SlidesDocument: NSDocument {
    private var data = Data()

    override class var autosavesInPlace: Bool { false }
    override class func canConcurrentlyReadDocuments(ofType typeName: String) -> Bool { false }

    override func read(from data: Data, ofType typeName: String) throws {
        // .pptx is a zip ("PK"). The old binary .ppt is not supported.
        guard data.starts(with: [0x50, 0x4B]) else {
            throw NSError(domain: "Quilldown", code: 1, userInfo: [
                NSLocalizedDescriptionKey: "Old .ppt files are not supported. Save the deck as .pptx and open that.",
            ])
        }
        self.data = data
    }

    override func data(ofType typeName: String) throws -> Data { data }

    /// Read only: Cmd+S does nothing and closing never asks to save.
    @objc override func save(_ sender: Any?) {}
    override func updateChangeCount(_ change: NSDocument.ChangeType) {}

    override func makeWindowControllers() {
        let vc = SlidesViewController(data: data, key: fileURL?.standardizedFileURL.path ?? "")
        let window = NSWindow(contentViewController: vc)
        window.setContentSize(NSSize(width: 1100, height: 760))
        window.styleMask.formUnion([.titled, .closable, .miniaturizable, .resizable])
        window.titlebarAppearsTransparent = true
        window.backgroundColor = QD.canvasNS
        window.center()
        window.setFrameAutosaveName("SlidesDocument")
        addWindowController(NSWindowController(window: window))
    }
}

final class SlidesViewController: NSViewController, WKScriptMessageHandler, WKNavigationDelegate {
    private let data: Data
    private let key: String
    private let web: WKWebView
    private static let prefsKey = "slidesPrefs"

    init(data: Data, key: String) {
        self.data = data
        self.key = key
        let cfg = WKWebViewConfiguration()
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

    private let gearHost = NSHostingView(rootView: SlidesGear())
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
        // The floating gear sits in the lower right; once hidden it moves to a small gear at the top right.
        gearBottom = [gearHost.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -18),
                      gearHost.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -18)]
        gearTop = [gearHost.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -12),
                   gearHost.topAnchor.constraint(equalTo: container.topAnchor, constant: 38)]
        view = container
        applyGearPlacement()
        NotificationCenter.default.addObserver(forName: .slidesSwipeChanged, object: nil, queue: .main) { [weak self] n in
            if let m = n.object as? String { self?.web.evaluateJavaScript("QDSlides.setSwipe('\(m)')", completionHandler: nil) }
        }
        NotificationCenter.default.addObserver(forName: UserDefaults.didChangeNotification, object: nil, queue: .main) { [weak self] _ in
            self?.applyGearPlacement()
        }
        preferredContentSize = NSSize(width: 1100, height: 760)
        guard let base = Bundle.main.resourceURL?.appendingPathComponent("slides") else { return }
        web.loadFileURL(base.appendingPathComponent("slides.html"), allowingReadAccessTo: base)
    }

    private var inFullScreen = false

    private func applyGearPlacement() {
        let hidden = UserDefaults.standard.bool(forKey: ChromePrefs.hiddenKey)
        NSLayoutConstraint.deactivate(hidden ? gearBottom : gearTop)
        NSLayoutConstraint.activate(hidden ? gearTop : gearBottom)
        gearHost.isHidden = inFullScreen
        // keep the page's own buttons clear of the floating gear
        let inset = (hidden || inFullScreen) ? 16 : 68
        web.evaluateJavaScript("window.QDSlides && QDSlides.setBottomInset(\(inset))", completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let b64 = data.base64EncodedString()
        let js = "QDSlides.openB64(b64, key)"
        webView.callAsyncJavaScript(js, arguments: ["b64": b64, "key": key], in: nil, in: .page) { _ in }
        applyGearPlacement()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        if type == "fullscreen" { view.window?.toggleFullScreen(nil); return }
        if type == "pref", let k = body["k"] as? String, let v = body["v"] as? String {
            var prefs = UserDefaults.standard.dictionary(forKey: Self.prefsKey) as? [String: String] ?? [:]
            prefs[k] = v
            UserDefaults.standard.set(prefs, forKey: Self.prefsKey)
        }
    }

    override func viewDidAppear() {
        super.viewDidAppear()
        guard let w = view.window else { return }
        // The Esc key and the green button also change full screen: keep the page in step with the real window state.
        NotificationCenter.default.addObserver(forName: NSWindow.didEnterFullScreenNotification, object: w, queue: .main) { [weak self] _ in
            self?.web.evaluateJavaScript("QDSlides.setFullscreen(true, true)", completionHandler: nil)
            self?.inFullScreen = true; self?.applyGearPlacement()
        }
        NotificationCenter.default.addObserver(forName: NSWindow.didExitFullScreenNotification, object: w, queue: .main) { [weak self] _ in
            self?.web.evaluateJavaScript("QDSlides.setFullscreen(false, true)", completionHandler: nil)
            self?.inFullScreen = false; self?.applyGearPlacement()
        }
    }

    deinit { NotificationCenter.default.removeObserver(self); web.configuration.userContentController.removeScriptMessageHandler(forName: "qd") }
}

/// The slides window's gear: floating in the lower right, small when the floating button is hidden.
struct SlidesGear: View {
    @AppStorage(ChromePrefs.hiddenKey) private var hidden = false
    var body: some View {
        Group {
            if hidden { BarGear(kind: .slides) } else { FloatingGear(kind: .slides) }
        }
        .fixedSize()
    }
}
