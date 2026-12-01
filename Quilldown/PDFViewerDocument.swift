import SwiftUI
import PDFKit
import Combine

enum PDFTool: String, CaseIterable {
    case select, highlight, pen, pencil, eraser
    var label: String {
        switch self {
        case .select: return "Select"
        case .highlight: return "Highlighter"
        case .pen: return "Pen"
        case .pencil: return "Pencil"
        case .eraser: return "Eraser"
        }
    }
    var symbol: String {
        switch self {
        case .select: return "cursorarrow"
        case .highlight: return "highlighter"
        case .pen: return "pencil.line"
        case .pencil: return "pencil"
        case .eraser: return "eraser"
        }
    }
}

/// PDFView that can mark up pages: text highlights (select text, release) and freehand ink (pen, pencil).
final class AnnotatingPDFView: PDFView {
    var tool: PDFTool = .select
    var inkColor: NSColor = .black
    weak var owner: PDFViewerDocument?

    private var strokePage: PDFPage?
    private var strokePoints: [CGPoint] = []
    private var liveAnnotation: PDFAnnotation?

    static let highlightColor = NSColor.systemYellow.withAlphaComponent(0.45)

    /// Author written into every annotation this app creates, so markup can be told apart from other apps'.
    static let author = "Quilldown"

    // Files dropped on the window open as documents (the PDFView would otherwise ignore them).
    private func registerFileDrop() { registerForDraggedTypes([.fileURL]) }
    override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); registerFileDrop() }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        FileDrop.urls(sender).isEmpty ? super.draggingEntered(sender) : .copy
    }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        FileDrop.urls(sender).isEmpty ? super.draggingUpdated(sender) : .copy
    }
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        FileDrop.urls(sender).isEmpty ? super.prepareForDragOperation(sender) : true
    }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let urls = FileDrop.urls(sender)
        guard !urls.isEmpty else { return super.performDragOperation(sender) }
        FileDrop.open(urls)
        return true
    }

    override func mouseDown(with event: NSEvent) {
        if tool == .eraser { eraseAt(event); return }
        guard tool == .pen || tool == .pencil else { super.mouseDown(with: event); return }
        let p = convert(event.locationInWindow, from: nil)
        guard let page = page(for: p, nearest: true) else { return }
        strokePage = page
        strokePoints = [convert(p, to: page)]
    }

    override func mouseDragged(with event: NSEvent) {
        if tool == .eraser { eraseAt(event); return }
        guard (tool == .pen || tool == .pencil), let page = strokePage else { super.mouseDragged(with: event); return }
        let p = convert(event.locationInWindow, from: nil)
        strokePoints.append(convert(p, to: page))
        if let live = liveAnnotation { page.removeAnnotation(live) }
        let a = makeInk(points: strokePoints)
        page.addAnnotation(a)
        liveAnnotation = a
    }

    override func mouseUp(with event: NSEvent) {
        if tool == .pen || tool == .pencil {
            if let page = strokePage, let live = liveAnnotation {
                owner?.registerAdded(live, on: page, name: "Draw")
            }
            strokePage = nil; strokePoints = []; liveAnnotation = nil
            return
        }
        super.mouseUp(with: event)
        if tool == .highlight, let sel = currentSelection, !(sel.string ?? "").isEmpty { applyHighlight(sel) }
    }

    /// Removes the ink or highlight under the pointer (undoable). Works on markup from saved copies too.
    private func eraseAt(_ event: NSEvent) {
        let p = convert(event.locationInWindow, from: nil)
        guard let page = page(for: p, nearest: false) else { return }
        let pt = convert(p, to: page)
        for a in page.annotations.reversed() where Self.hit(a, at: pt) {
            owner?.registerRemoved(a, from: page, name: "Erase")
            return
        }
    }

    static func hit(_ a: PDFAnnotation, at pt: CGPoint, tolerance: CGFloat = 6) -> Bool {
        let type = a.type ?? ""
        if type == "Highlight" { return a.bounds.insetBy(dx: -2, dy: -2).contains(pt) }
        guard type == "Ink", a.bounds.insetBy(dx: -tolerance, dy: -tolerance).contains(pt) else { return false }
        for path in a.paths ?? [] {
            var last: CGPoint?
            var pts = [CGPoint](repeating: .zero, count: 3)
            for i in 0..<path.elementCount {
                let kind = path.element(at: i, associatedPoints: &pts)
                guard kind == .moveTo || kind == .lineTo else { continue }
                let q = CGPoint(x: pts[0].x + a.bounds.origin.x, y: pts[0].y + a.bounds.origin.y)
                if let l = last, distance(pt, from: l, to: q) <= tolerance { return true }
                if hypot(pt.x - q.x, pt.y - q.y) <= tolerance { return true }
                last = q
            }
        }
        return false
    }

    private static func distance(_ p: CGPoint, from a: CGPoint, to b: CGPoint) -> CGFloat {
        let dx = b.x - a.x, dy = b.y - a.y
        let len2 = dx * dx + dy * dy
        guard len2 > 0 else { return hypot(p.x - a.x, p.y - a.y) }
        let t = max(0, min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2))
        return hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
    }

    func makeInk(points: [CGPoint]) -> PDFAnnotation {
        let width: CGFloat = tool == .pen ? 2.4 : 1.3
        let color = tool == .pen ? inkColor : inkColor.withAlphaComponent(0.6)
        var minX = CGFloat.greatestFiniteMagnitude, minY = minX, maxX = -minX, maxY = -minX
        for q in points { minX = min(minX, q.x); minY = min(minY, q.y); maxX = max(maxX, q.x); maxY = max(maxY, q.y) }
        let pad = width + 2
        let bounds = CGRect(x: minX - pad, y: minY - pad, width: maxX - minX + 2 * pad, height: maxY - minY + 2 * pad)
        let path = NSBezierPath()
        for (i, q) in points.enumerated() {
            let r = CGPoint(x: q.x - bounds.origin.x, y: q.y - bounds.origin.y)
            if i == 0 { path.move(to: r); path.line(to: r) } else { path.line(to: r) }
        }
        let a = PDFAnnotation(bounds: bounds, forType: .ink, withProperties: nil)
        a.userName = Self.author
        a.color = color
        let border = PDFBorder(); border.lineWidth = width
        a.border = border
        a.add(path)
        return a
    }

    func applyHighlight(_ selection: PDFSelection) {
        var made: [(PDFAnnotation, PDFPage)] = []
        for line in selection.selectionsByLine() {
            for page in line.pages {
                let r = line.bounds(for: page)
                if r.isEmpty { continue }
                let a = PDFAnnotation(bounds: r, forType: .highlight, withProperties: nil)
                a.userName = Self.author
                a.color = Self.highlightColor
                a.markupType = .highlight
                a.quadrilateralPoints = [
                    NSValue(point: CGPoint(x: 0, y: r.height)), NSValue(point: CGPoint(x: r.width, y: r.height)),
                    NSValue(point: CGPoint(x: 0, y: 0)), NSValue(point: CGPoint(x: r.width, y: 0)),
                ]
                page.addAnnotation(a)
                made.append((a, page))
            }
        }
        for (a, page) in made { owner?.registerAdded(a, on: page, name: "Highlight") }
        clearSelection()
    }
}

/// PDF document: view, search, bookmarks, go to page, share, and markup (highlighter, pen, pencil).
/// Markup is written into the PDF itself on Save, so other PDF apps show it.
@objc(PDFViewerDocument)
final class PDFViewerDocument: NSDocument, ObservableObject {
    let pdfView = AnnotatingPDFView()

    @Published var tool: PDFTool = .select { didSet { pdfView.tool = tool } }
    @Published var color: NSColor = .black { didSet { pdfView.inkColor = color } }
    @Published var pageIndex = 0
    @Published var pageCount = 0
    @Published var bookmarks: [Int] = []
    @Published var results: [PDFSelection] = []
    @Published var resultIndex = 0
    private var pageObserver: NSObjectProtocol?

    override init() {
        super.init()
        hasUndoManager = true
        pdfView.autoScales = true
        pdfView.displayMode = .singlePageContinuous
        pdfView.displayDirection = .vertical
        pdfView.displaysPageBreaks = true
        pdfView.owner = self
        pageObserver = NotificationCenter.default.addObserver(forName: .PDFViewPageChanged, object: pdfView, queue: .main) { [weak self] _ in
            guard let self, let doc = self.pdfView.document, let page = self.pdfView.currentPage else { return }
            self.pageIndex = doc.index(for: page)
        }
    }

    deinit { if let pageObserver { NotificationCenter.default.removeObserver(pageObserver) } }

    override class var autosavesInPlace: Bool { false }
    override class func canConcurrentlyReadDocuments(ofType typeName: String) -> Bool { false }

    override func read(from url: URL, ofType typeName: String) throws {
        guard let doc = PDFDocument(url: url) else { throw CocoaError(.fileReadCorruptFile) }
        pdfView.document = doc
        pageCount = doc.pageCount
        bookmarks = Self.loadBookmarks(url)
    }

    override func write(to url: URL, ofType typeName: String) throws {
        guard let doc = pdfView.document, doc.write(to: url) else { throw CocoaError(.fileWriteUnknown) }
    }

    // MARK: save: never touches the original

    /// True while there is markup that is not in the "-qd" copy yet.
    @Published var unsaved = false
    @Published var statusMessage: String?
    @Published var autoSave: Bool = UserDefaults.standard.bool(forKey: "pdfAutoSave") {
        didSet { UserDefaults.standard.set(autoSave, forKey: "pdfAutoSave"); if autoSave && unsaved { scheduleAutoSave() } }
    }
    private var autoSaveWork: DispatchWorkItem?

    /// "<name>-qd.pdf" next to the original. A file that already ends in "-qd" is its own copy.
    var copyURL: URL? {
        guard let url = fileURL else { return nil }
        let base = url.deletingPathExtension().lastPathComponent
        if base.hasSuffix("-qd") { return url }
        return url.deletingLastPathComponent().appendingPathComponent(base + "-qd.pdf")
    }

    /// Writes the document with its markup to the copy. The original file is not written.
    @discardableResult
    func saveCopy() -> URL? {
        guard let doc = pdfView.document, let dest = copyURL else { return nil }
        autoSaveWork?.cancel()
        guard doc.write(to: dest) else { flash("Could not save the copy"); return nil }
        unsaved = false
        flash("Saved " + dest.lastPathComponent)
        return dest
    }

    private func flash(_ text: String) {
        statusMessage = text
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
            if self?.statusMessage == text { self?.statusMessage = nil }
        }
    }

    private func scheduleAutoSave() {
        autoSaveWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.saveCopy() }
        autoSaveWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 4, execute: work)
    }

    private func markChanged() {
        unsaved = true
        if autoSave { scheduleAutoSave() }
    }

    /// Cmd+S saves the copy, never the original.
    @objc override func save(_ sender: Any?) { saveCopy() }

    /// Markup edits do not make the original "edited": no "save changes?" sheet, and the file stays as it is.
    override func updateChangeCount(_ change: NSDocument.ChangeType) {}

    override func makeWindowControllers() {
        let host = NSHostingController(rootView: PDFContentView(doc: self))
        let window = NSWindow(contentViewController: host)
        window.setContentSize(NSSize(width: 1000, height: 820))
        window.styleMask.formUnion([.titled, .closable, .miniaturizable, .resizable])
        window.center()
        window.setFrameAutosaveName("PDFViewerDocument")
        addWindowController(NSWindowController(window: window))
        unlockIfNeeded(in: window)
    }

    /// Password-protected PDFs stay blank until unlocked.
    private func unlockIfNeeded(in window: NSWindow) {
        guard let doc = pdfView.document, doc.isLocked else { return }
        DispatchQueue.main.async {
            let alert = NSAlert()
            alert.messageText = "This PDF is password protected"
            alert.addButton(withTitle: "Open")
            alert.addButton(withTitle: "Cancel")
            let field = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 240, height: 24))
            alert.accessoryView = field
            alert.beginSheetModal(for: window) { response in
                guard response == .alertFirstButtonReturn else { return }
                if doc.unlock(withPassword: field.stringValue) {
                    self.pdfView.document = doc
                    self.pageCount = doc.pageCount
                } else { self.unlockIfNeeded(in: window) }
            }
        }
    }

    // MARK: markup + undo

    func registerAdded(_ annotation: PDFAnnotation, on page: PDFPage, name: String) {
        undoManager?.registerUndo(withTarget: self) { doc in doc.remove(annotation, from: page, name: name) }
        undoManager?.setActionName(name)
        pdfView.annotationsChanged(on: page)
        markChanged()
    }

    func registerRemoved(_ annotation: PDFAnnotation, from page: PDFPage, name: String) { remove(annotation, from: page, name: name) }

    private func remove(_ annotation: PDFAnnotation, from page: PDFPage, name: String) {
        page.removeAnnotation(annotation)
        undoManager?.registerUndo(withTarget: self) { doc in doc.readd(annotation, to: page, name: name) }
        undoManager?.setActionName(name)
        pdfView.annotationsChanged(on: page)
        markChanged()
    }

    private func readd(_ annotation: PDFAnnotation, to page: PDFPage, name: String) {
        page.addAnnotation(annotation)
        undoManager?.registerUndo(withTarget: self) { doc in doc.remove(annotation, from: page, name: name) }
        undoManager?.setActionName(name)
        pdfView.annotationsChanged(on: page)
        markChanged()
    }

    // MARK: search

    func search(_ query: String) {
        pdfView.highlightedSelections = nil
        results = []; resultIndex = 0
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty, let doc = pdfView.document else { return }
        let found = doc.findString(q, withOptions: [.caseInsensitive])
        for s in found { s.color = NSColor.systemYellow.withAlphaComponent(0.6) }
        results = found
        pdfView.highlightedSelections = found
        if !found.isEmpty { showResult(0) }
    }

    func step(_ delta: Int) {
        guard !results.isEmpty else { return }
        showResult((resultIndex + delta + results.count) % results.count)
    }

    private func showResult(_ i: Int) {
        resultIndex = i
        let s = results[i]
        pdfView.setCurrentSelection(s, animate: true)
        pdfView.go(to: s)
    }

    func clearSearch() {
        pdfView.highlightedSelections = nil
        results = []
    }

    // MARK: go to page, bookmarks

    func goTo(page n: Int) {
        guard let doc = pdfView.document, n >= 1, n <= doc.pageCount, let p = doc.page(at: n - 1) else { return }
        pdfView.go(to: p)
    }

    var isBookmarked: Bool { bookmarks.contains(pageIndex) }

    func toggleBookmark() {
        if let i = bookmarks.firstIndex(of: pageIndex) { bookmarks.remove(at: i) } else { bookmarks = (bookmarks + [pageIndex]).sorted() }
        saveBookmarks()
    }

    private static func key(_ url: URL) -> String { "pdfBookmarks:" + url.standardizedFileURL.path }
    private static func loadBookmarks(_ url: URL) -> [Int] { (UserDefaults.standard.array(forKey: key(url)) as? [Int]) ?? [] }
    private func saveBookmarks() {
        guard let url = fileURL else { return }
        UserDefaults.standard.set(bookmarks, forKey: Self.key(url))
    }

    override var fileURL: URL? {
        didSet { if let url = fileURL, url != oldValue, pdfView.document != nil { bookmarks = Self.loadBookmarks(url) } }
    }

    // MARK: share

    /// Shares a copy that includes the current markup (the file on disk may not have it yet).
    func share(from view: NSView) {
        guard let doc = pdfView.document else { return }
        let name = fileURL?.lastPathComponent ?? "document.pdf"
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("QuilldownShare-\(UUID().uuidString)")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent(name)
        guard doc.write(to: url) else { return }
        NSSharingServicePicker(items: [url]).show(relativeTo: view.bounds, of: view, preferredEdge: .minY)
    }
}

private struct PDFRepresentable: NSViewRepresentable {
    let pdfView: PDFView
    func makeNSView(context: Context) -> PDFView { pdfView }
    func updateNSView(_ nsView: PDFView, context: Context) {}
}

private struct ThumbnailRepresentable: NSViewRepresentable {
    let pdfView: PDFView
    func makeNSView(context: Context) -> PDFThumbnailView {
        let t = PDFThumbnailView()
        t.pdfView = pdfView
        t.thumbnailSize = CGSize(width: 96, height: 128)
        return t
    }
    func updateNSView(_ nsView: PDFThumbnailView, context: Context) {}
}

/// Anchor for the share picker.
private struct ShareAnchor: NSViewRepresentable {
    let onReady: (NSView) -> Void
    func makeNSView(context: Context) -> NSView { let v = NSView(); DispatchQueue.main.async { onReady(v) }; return v }
    func updateNSView(_ nsView: NSView, context: Context) {}
}

struct PDFContentView: View {
    @ObservedObject var doc: PDFViewerDocument
    @State private var showSidebar = false
    @State private var sidebarTab = 0
    @State private var query = ""
    @State private var showSearch = false
    @State private var pageText = "1"
    @State private var shareView: NSView?
    @AppStorage(ChromePrefs.hiddenKey) private var gearHidden = false
    @FocusState private var searchFocused: Bool

    private static let inkColors: [(String, NSColor)] = [
        ("Black", .black), ("Red", .systemRed), ("Blue", .systemBlue), ("Green", .systemGreen),
    ]

    /// The page fills the window. The page/search capsules, the sidebar and the tool dock all float over it, so
    /// choosing a tool or opening the sidebar never moves the page that is being read or marked up.
    var body: some View {
        ZStack(alignment: .top) {
            PDFRepresentable(pdfView: doc.pdfView)
                .background(QD.canvas)
                .overlay(alignment: .leading) {
                    if showSidebar {
                        sidebar.frame(width: 170)
                            .background(.regularMaterial)
                            .overlay(alignment: .trailing) { Rectangle().fill(QD.line).frame(width: 1) }
                            .transition(.move(edge: .leading).combined(with: .opacity))
                            .padding(.top, 0)
                    }
                }
                .overlay(alignment: .bottom) { dock.padding(.bottom, 20) }
                .overlay(alignment: .bottomTrailing) { cornerButtons.padding(18) }
            VStack(spacing: 8) {
                topBar
                if showSearch { searchBar.padding(.horizontal, 12) }
                Spacer(minLength: 0)
            }
            .allowsHitTesting(true)
        }
        .overlay(alignment: .top) {
            if let m = doc.statusMessage {
                Text(m).font(.system(size: 12, weight: .medium)).foregroundStyle(Color.white)
                    .padding(.horizontal, 14).frame(height: 28)
                    .background(QD.ink, in: Capsule())
                    .padding(.top, 54)
                    .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.15), value: doc.statusMessage)
        .background(WindowTint(hex: nil))
        .tint(QD.accent)
        .frame(minWidth: 640, minHeight: 420)
        .background(hiddenShortcuts)
        .animation(.easeOut(duration: 0.18), value: showSidebar)
        .onChange(of: doc.pageIndex) { _, v in pageText = String(v + 1) }
        .onAppear {
            doc.pdfView.pageBreakMargins = NSEdgeInsets(top: 52, left: 14, bottom: 84, right: 14)
        }
    }

    private var glass: some ShapeStyle { QD.bg.opacity(0.88) }

    private var topBar: some View {
        HStack(spacing: 8) {
            HStack(spacing: 2) {
                QDIconButton(symbol: "sidebar.left", active: showSidebar, size: 26) { showSidebar.toggle() }
                    .help("Pages and bookmarks (Cmd+B)")
                TextField("", text: $pageText)
                    .textFieldStyle(.plain)
                    .frame(width: 22).multilineTextAlignment(.trailing)
                    .font(.system(size: 12, weight: .bold))
                    .onSubmit { if let n = Int(pageText) { doc.goTo(page: n) } }
                Text("/ \(doc.pageCount)").font(.system(size: 12)).foregroundStyle(QD.text2)
                    .padding(.trailing, 8)
            }
            .padding(.horizontal, 5).frame(height: 30)
            .background(glass, in: Capsule())
            .overlay(Capsule().stroke(QD.line, lineWidth: 1))
            .shadow(color: .black.opacity(0.10), radius: 8, y: 3)
            Spacer()
            HStack(spacing: 0) {
                QDIconButton(symbol: "magnifyingglass", active: showSearch, size: 26) { toggleSearch() }
                    .help("Find (Cmd+F)")
                QDIconButton(symbol: "square.and.arrow.down", active: doc.unsaved, size: 26) { doc.saveCopy() }
                    .help("Save a copy with markup (-qd). The original is never changed. (Cmd+S)")
                QDIconButton(symbol: "square.and.arrow.up", size: 26) { if let v = shareView { doc.share(from: v) } }
                    .help("Share")
                    .background(ShareAnchor { shareView = $0 })
                if gearHidden { BarGear(kind: .pdf, pdf: doc) { if let v = shareView { doc.share(from: v) } } }
            }
            .padding(.horizontal, 5).frame(height: 30)
            .background(glass, in: Capsule())
            .overlay(Capsule().stroke(QD.line, lineWidth: 1))
            .shadow(color: .black.opacity(0.10), radius: 8, y: 3)
        }
        .padding(.horizontal, 12).padding(.top, 10)
    }

    /// Bookmark and settings, lower right, so they are easy to reach and never cover the page's text column.
    private var cornerButtons: some View {
        VStack(spacing: 10) {
            Button { doc.toggleBookmark() } label: {
                Image(systemName: doc.isBookmarked ? "bookmark.fill" : "bookmark")
                    .font(.system(size: 14, weight: .medium)).foregroundStyle(Color.white)
                    .frame(width: 36, height: 36).background(QD.ink, in: Circle()).contentShape(Circle())
            }
            .buttonStyle(.plain).help("Bookmark this page (Cmd+D)")
            if !gearHidden { FloatingGear(kind: .pdf, pdf: doc) { if let v = shareView { doc.share(from: v) } } }
        }
        .shadow(color: .black.opacity(0.28), radius: 8, y: 4)
    }

    private var dock: some View {
        VStack(spacing: 10) {
            if doc.tool == .pen || doc.tool == .pencil {
                HStack(spacing: 12) {
                    ForEach(Self.inkColors, id: \.0) { name, c in
                        Button { doc.color = c } label: {
                            Circle().fill(Color(nsColor: c)).frame(width: 14, height: 14)
                                .overlay(Circle().stroke(Color.white.opacity(doc.color == c ? 1 : 0.3), lineWidth: doc.color == c ? 2 : 1).padding(-3))
                        }
                        .buttonStyle(.plain).help(name)
                    }
                }
                .padding(.horizontal, 14).frame(height: 30)
                .background(QD.ink, in: Capsule())
                .shadow(color: .black.opacity(0.28), radius: 10, y: 4)
            }
            HStack(spacing: 2) {
                ForEach(PDFTool.allCases, id: \.self) { t in
                    Button { doc.tool = t } label: {
                        Image(systemName: t.symbol)
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(doc.tool == t ? Color(nsColor: QD.inkNS) : QD.ink2)
                            .frame(width: 34, height: 34)
                            .background(doc.tool == t ? Color.white : Color.clear, in: Circle())
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain).help(t.label)
                }
            }
            .padding(4)
            .background(QD.ink, in: Capsule())
            .shadow(color: .black.opacity(0.34), radius: 16, y: 8)
        }
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            TextField("Find in document", text: $query)
                .textFieldStyle(.roundedBorder)
                .focused($searchFocused)
                .onSubmit { if doc.results.isEmpty { doc.search(query) } else { doc.step(1) } }
                .onChange(of: query) { _, q in doc.search(q) }
            Text(doc.results.isEmpty ? (query.isEmpty ? "" : "No results") : "\(doc.resultIndex + 1) / \(doc.results.count)")
                .font(.callout).foregroundStyle(.secondary)
            Button { doc.step(-1) } label: { Image(systemName: "chevron.up") }.disabled(doc.results.isEmpty)
            Button { doc.step(1) } label: { Image(systemName: "chevron.down") }.disabled(doc.results.isEmpty)
            Button { toggleSearch() } label: { Image(systemName: "xmark") }
        }
        .buttonStyle(.borderless)
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(glass, in: Capsule())
        .overlay(Capsule().stroke(QD.line, lineWidth: 1))
    }

    private var sidebar: some View {
        VStack(spacing: 0) {
            Picker("", selection: $sidebarTab) {
                Text("Pages").tag(0)
                Text("Bookmarks").tag(1)
            }
            .pickerStyle(.segmented).labelsHidden().padding(6)
            if sidebarTab == 0 {
                ThumbnailRepresentable(pdfView: doc.pdfView)
            } else if doc.bookmarks.isEmpty {
                Text("No bookmarks").foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List(doc.bookmarks, id: \.self) { i in
                    Button("Page \(i + 1)") { doc.goTo(page: i + 1) }.buttonStyle(.plain)
                }
            }
        }
    }

    private var hiddenShortcuts: some View {
        Group {
            Button("") { toggleSearch() }.keyboardShortcut("f", modifiers: .command)
            Button("") { doc.toggleBookmark() }.keyboardShortcut("d", modifiers: .command)
            Button("") { showSidebar.toggle() }.keyboardShortcut("b", modifiers: .command)
        }
        .frame(width: 0, height: 0).opacity(0)
    }

    private func toggleSearch() {
        showSearch.toggle()
        if showSearch { DispatchQueue.main.async { searchFocused = true } }
        else { query = ""; doc.clearSearch() }
    }
}
