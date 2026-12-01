package com.quilldown.viewer

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toolbar
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date
import java.util.Locale

/**
 * Single-screen markdown viewer. Loads the same `render.html` + bundled
 * markdown-it / KaTeX / Prism assets used by the macOS build, so rendering
 * fidelity is identical. No editor, no ads, no network.
 *
 * Three entry points to open a file:
 *  1. External `ACTION_VIEW` intent (file manager, Drive, share sheet)
 *  2. "Open File" button → `ACTION_OPEN_DOCUMENT` (system file picker)
 *  3. Tapping an item in the recent-files list on the empty screen
 */
class MainActivity : androidx.activity.ComponentActivity() {

    private lateinit var webView: WebView
    private lateinit var pdfWeb: WebView
    private lateinit var slidesWeb: WebView
    private lateinit var slides: SlidesViewer
    private lateinit var pdf: PdfViewer
    private lateinit var emptyState: View
    private lateinit var recentList: LinearLayout
    private lateinit var toolbar: Toolbar

    private lateinit var recent: RecentFilesStore
    private var pendingMarkdown: String? = null
    /** 지금 연 파일이 .txt면 마크다운으로 해석하지 않고 원문 그대로 보인다(render.html renderPlain). */
    private var plainText = false
    private lateinit var plainStyle: PlainTextStyle
    private var pageLoaded = false

    private val pickFile = registerForActivityResult(
        object : androidx.activity.result.contract.ActivityResultContract<Unit, Uri?>() {
            override fun createIntent(context: android.content.Context, input: Unit): Intent {
                return Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(
                        Intent.EXTRA_MIME_TYPES,
                        arrayOf("text/markdown", "text/x-markdown", "text/plain", "application/pdf", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/vnd.ms-powerpoint", "*/*"),
                    )
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
                }
            }

            override fun parseResult(resultCode: Int, intent: Intent?): Uri? {
                if (resultCode != Activity.RESULT_OK) return null
                return intent?.data
            }
        },
    ) { uri: Uri? ->
        if (uri != null) openUri(uri, persistGrant = true)
    }

    /** Light (cream) is the default look. The system dark mode is followed only when the user turns that on. */
    override fun attachBaseContext(base: Context) {
        val follow = base.getSharedPreferences("app_theme", Context.MODE_PRIVATE).getBoolean("follow_dark", false)
        if (follow) { super.attachBaseContext(base); return }
        val cfg = android.content.res.Configuration(base.resources.configuration)
        cfg.uiMode = (cfg.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK.inv()) or android.content.res.Configuration.UI_MODE_NIGHT_NO
        super.attachBaseContext(base.createConfigurationContext(cfg))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        recent = RecentFilesStore(this)
        setContentView(R.layout.activity_main)

        toolbar = findViewById(R.id.toolbar)
        webView = findViewById(R.id.web_view)
        pdfWeb = findViewById(R.id.pdf_web)
        pdf = PdfViewer(this, pdfWeb).also { it.setup() }
        slidesWeb = findViewById(R.id.slides_web)
        slides = SlidesViewer(this, slidesWeb).also {
            it.dark = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
            it.setup()
        }
        emptyState = findViewById(R.id.empty_state)
        recentList = findViewById(R.id.recent_list)

        toolbar.title = getString(R.string.app_name)
        toolbar.inflateMenu(R.menu.main_menu)
        toolbar.overflowIcon = getDrawable(R.drawable.ic_more)
        toolbar.menu.findItem(R.id.action_follow_dark)?.isChecked = getSharedPreferences("app_theme", MODE_PRIVATE).getBoolean("follow_dark", false)
        plainStyle = PlainTextStyle(this)
        findViewById<android.widget.EditText>(R.id.filter_input).addTextChangedListener(object : android.text.TextWatcher {
            override fun afterTextChanged(e: android.text.Editable?) { renderEmptyState() }
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
        })
        toolbar.setOnMenuItemClickListener(::onMenu)
        val settingsFab = findViewById<View>(R.id.fab_settings)
        settingsFab.setOnClickListener { showSettingsMenu(it) }
        val markFab = findViewById<android.widget.ImageView>(R.id.fab_bookmark)
        markFab.setOnClickListener { pdf.toggleBookmark() }
        markFab.setOnLongClickListener { pdf.showBookmarks(); true }
        pdf.onMark = { on -> markFab.setImageResource(if (on) R.drawable.ic_bookmark_fill else R.drawable.ic_bookmark) }
        setPdfMenu(false)
        applyBars(null)
        findViewById<View>(R.id.open_button).setOnClickListener { pickFile.launch(Unit) }

        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = true
            allowContentAccess = true
            builtInZoomControls = true
            displayZoomControls = false
            useWideViewPort = false
            loadWithOverviewMode = false
        }
        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                pageLoaded = true
                pendingMarkdown?.let {
                    inject(it)
                    pendingMarkdown = null
                }
            }
        }
        webView.loadUrl("file:///android_asset/render.html")

        renderEmptyState()
        intent?.data?.let { openUri(it, persistGrant = false) }
    }

    /** Back leaves full screen first; a second Back goes on as usual. */
    @Suppress("OVERRIDE_DEPRECATION")
    override fun onBackPressed() {
        if (::slides.isInitialized && slides.fullscreen) { slides.exitFullscreen(); return }
        @Suppress("DEPRECATION")
        super.onBackPressed()
    }

    override fun onPause() {
        super.onPause()
        if (pdfWeb.visibility == View.VISIBLE) pdf.flush()
    }

    private fun onMenu(item: android.view.MenuItem): Boolean {
        return when (item.itemId) {
            R.id.action_open -> { pickFile.launch(Unit); true }
            R.id.action_follow_dark -> {
                val prefs = getSharedPreferences("app_theme", MODE_PRIVATE)
                prefs.edit().putBoolean("follow_dark", !prefs.getBoolean("follow_dark", false)).apply()
                recreate(); true
            }
            R.id.action_search -> {
                val f = findViewById<android.widget.EditText>(R.id.filter_input)
                if (f.visibility == View.VISIBLE) { f.setText(""); f.visibility = View.GONE }
                else {
                    f.visibility = View.VISIBLE; f.requestFocus()
                    (getSystemService(INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager).showSoftInput(f, 0)
                }
                true
            }
            R.id.action_save_pdf -> { pdf.saveNow(); true }
            R.id.action_autosave_pdf -> { pdf.autoSave = !pdf.autoSave; item.isChecked = pdf.autoSave; true }
            R.id.action_share_pdf -> { pdf.shareOriginal(); true }
            R.id.action_share_marked -> { pdf.shareWithMarkup(); true }
            R.id.action_text_settings -> {
                plainStyle.showDialog(this) {
                    if (pageLoaded) webView.evaluateJavascript("setPlainStyle(${plainStyle.json()});", null)
                    applyBars(if (plainText) plainStyle.pageBackground() else null)
                }
                true
            }
            else -> false
        }
    }

    /** The same actions as the toolbar overflow menu, but under the thumb. */
    private fun showSettingsMenu(anchor: View) {
        val popup = android.widget.PopupMenu(this, anchor, android.view.Gravity.END)
        popup.menuInflater.inflate(R.menu.main_menu, popup.menu)
        for (i in 0 until popup.menu.size()) {
            val m = popup.menu.getItem(i)
            val src = toolbar.menu.findItem(m.itemId)
            m.isVisible = src?.isVisible == true && m.itemId != R.id.action_search
            m.isChecked = src?.isChecked == true
        }
        popup.setOnMenuItemClickListener { onMenu(it) }
        popup.show()
    }

    /** Lower-right buttons exist only while a document is open: settings for every document, bookmark for PDFs. */
    private fun updateFabs(documentOpen: Boolean, pdfOpen: Boolean = false) {
        findViewById<View>(R.id.fab_settings).visibility = if (documentOpen) View.VISIBLE else View.GONE
        findViewById<View>(R.id.fab_bookmark).visibility = if (pdfOpen) View.VISIBLE else View.GONE
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.data?.let { openUri(it, persistGrant = false) }
    }

    // -----------------------------------------------------------------
    // File handling
    // -----------------------------------------------------------------

    /** A PDF whose name has no ".pdf" ending still starts with "%PDF-". */
    private fun hasPdfHeader(uri: Uri): Boolean = runCatching {
        contentResolver.openInputStream(uri)?.use { i ->
            val b = ByteArray(5); (i.read(b) == 5) && String(b, Charsets.ISO_8859_1) == "%PDF-"
        }
    }.getOrNull() == true

    /**
     * Makes the system bars and the toolbar follow the page behind them. [pageBg] is the reading background of a text
     * file with a custom theme; null means the app theme. Without this a dark page under a light bar looks broken.
     */
    private fun applyBars(pageBg: Int?) {
        val bg = pageBg ?: getColor(R.color.qd_bg)
        val dark = pageBg?.let { androidx_luma(it) < 0.5 }
            ?: ((resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES)
        val fg = if (pageBg != null) (if (dark) 0xFFF2F2F3.toInt() else 0xFF1C1C1E.toInt()) else getColor(R.color.qd_text)
        val fg2 = if (pageBg != null) (if (dark) 0xFFA2A2AB.toInt() else 0xFF6A6A71.toInt()) else getColor(R.color.qd_text2)
        findViewById<View>(R.id.root).setBackgroundColor(bg)
        toolbar.setBackgroundColor(bg)
        toolbar.setTitleTextColor(fg)
        toolbar.setSubtitleTextColor(fg2)
        toolbar.overflowIcon?.mutate()?.setTint(fg2)
        for (i in 0 until toolbar.menu.size()) toolbar.menu.getItem(i).icon?.mutate()?.setTint(fg2)
        window.statusBarColor = bg
        window.navigationBarColor = bg
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            val mask = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.insetsController?.setSystemBarsAppearance(if (dark) 0 else mask, mask)
        } else {
            @Suppress("DEPRECATION")
            var f = window.decorView.systemUiVisibility
            val light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or (if (android.os.Build.VERSION.SDK_INT >= 26) View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR else 0)
            f = if (dark) f and light.inv() else f or light
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = f
        }
    }

    private fun androidx_luma(c: Int) = (0.2126 * android.graphics.Color.red(c) + 0.7152 * android.graphics.Color.green(c) + 0.0722 * android.graphics.Color.blue(c)) / 255.0

    private fun readable(uri: Uri) =
        runCatching { contentResolver.openInputStream(uri)?.use { true } }.getOrNull() == true

    /**
     * Opens [uri]. If the original can no longer be read (the grant was only temporary and is gone), falls back to the
     * private copy made when the file was last opened. Only when neither works is the recent entry dropped.
     */
    private fun openUri(uri: Uri, persistGrant: Boolean) {
        // A grant from the picker is persistable. A VIEW intent sometimes offers one too; take it when it does.
        runCatching { contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
        val entryName = recent.load().firstOrNull { it.uri == uri }?.name
        val cached = recent.cacheFile(uri)
        val src = when {
            readable(uri) -> uri
            cached.exists() -> Uri.fromFile(cached)
            else -> null
        }
        if (src == null) {
            android.widget.Toast.makeText(this, "Cannot open this file any more. Open it again with Open File.", android.widget.Toast.LENGTH_LONG).show()
            recent.remove(uri)
            renderEmptyState()
            return
        }
        val fromCopy = src != uri
        val (qName, qSize) = if (fromCopy) (entryName ?: uri.lastPathSegment.orEmpty()) to cached.length() else queryNameAndSize(uri)
        val type = if (fromCopy) null else contentResolver.getType(uri)
        if (qName.lowercase().endsWith(".pdf") || type == "application/pdf" || hasPdfHeader(src)) {
            openPdf(uri, src, qName, qSize)
            return
        }
        if (qName.lowercase().endsWith(".pptx") || type == "application/vnd.openxmlformats-officedocument.presentationml.presentation") {
            openSlides(uri, src, qName, qSize)
            return
        }
        if (qName.lowercase().endsWith(".ppt") || type == "application/vnd.ms-powerpoint") {
            android.widget.Toast.makeText(this, "Old .ppt files are not supported. Save the deck as .pptx and open that.", android.widget.Toast.LENGTH_LONG).show()
            return
        }
        if (slides.fullscreen) slides.exitFullscreen()
        slidesWeb.visibility = View.GONE
        slides.release()
        pdfWeb.visibility = View.GONE
        toolbar.subtitle = null
        setPdfMenu(false)
        val text = runCatching {
            contentResolver.openInputStream(src)?.bufferedReader()?.use { it.readText() }
        }.getOrNull()
        if (text == null) {
            android.widget.Toast.makeText(this, "Could not read this file.", android.widget.Toast.LENGTH_LONG).show()
            renderEmptyState()
            return
        }

        plainText = qName.lowercase().endsWith(".txt") ||
            (type == "text/plain" && !Regex("\\.(md|markdown|mdown|mkd)$", RegexOption.IGNORE_CASE).containsMatchIn(qName))
        recent.add(uri, qName, qSize, makePreview(text))
        if (!fromCopy && text.length <= RecentFilesStore.MAX_COPY_BYTES) runCatching { cached.writeText(text) }
        toolbar.title = qName
        applyBars(if (plainText) plainStyle.pageBackground() else null)
        updateFabs(true)

        emptyState.visibility = View.GONE
        toolbar.menu.findItem(R.id.action_search)?.isVisible = false
        webView.visibility = View.VISIBLE
        if (pageLoaded) inject(text) else pendingMarkdown = text
    }

    private fun openPdf(uri: Uri, src: Uri, name: String, size: Long) {
        var recordedPages = 0
        pdf.onPage = { _, total ->
            // Page count becomes the row description in Recent (once per open).
            if (total > 0 && total != recordedPages) {
                recordedPages = total
                recent.add(uri, name, size, if (total == 1) "1 page" else "$total pages")
            }
        }
        pdf.open(src, name, key = uri.toString()) { err ->
            if (err != null) {
                android.widget.Toast.makeText(this, err, android.widget.Toast.LENGTH_LONG).show()
                renderEmptyState()
                return@open
            }
            recent.add(uri, name, size, "PDF")
            if (src == uri) pdf.copyOpenTo(recent.cacheFile(uri))
            toolbar.title = name
            applyBars(null)
            updateFabs(true, true)
            emptyState.visibility = View.GONE
        toolbar.menu.findItem(R.id.action_search)?.isVisible = false
            webView.visibility = View.GONE
            pdfWeb.visibility = View.VISIBLE
            setPdfMenu(true)
        }
    }

    private fun openSlides(uri: Uri, src: Uri, name: String, size: Long) {
        slides.open(src, uri.toString()) { err ->
            if (err != null) {
                android.widget.Toast.makeText(this, err, android.widget.Toast.LENGTH_LONG).show()
                renderEmptyState()
                return@open
            }
            recent.add(uri, name, size, "Slides")
            if (src == uri) slides.copyOpenTo(recent.cacheFile(uri))
            toolbar.title = name
            toolbar.subtitle = null
            applyBars(null)
            updateFabs(false)
            emptyState.visibility = View.GONE
            toolbar.menu.findItem(R.id.action_search)?.isVisible = false
            webView.visibility = View.GONE
            pdfWeb.visibility = View.GONE
            slidesWeb.visibility = View.VISIBLE
            setPdfMenu(false)
            toolbar.menu.findItem(R.id.action_text_settings)?.isVisible = false
        }
    }

    private fun setPdfMenu(on: Boolean) {
        toolbar.menu.findItem(R.id.action_save_pdf)?.isVisible = on
        toolbar.menu.findItem(R.id.action_autosave_pdf)?.apply { isVisible = on; isChecked = pdf.autoSave }
        toolbar.menu.findItem(R.id.action_share_pdf)?.isVisible = on
        toolbar.menu.findItem(R.id.action_share_marked)?.isVisible = on
        toolbar.menu.findItem(R.id.action_text_settings)?.isVisible = !on
    }

    private fun queryNameAndSize(uri: Uri): Pair<String, Long> {
        val cols = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        contentResolver.query(uri, cols, null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val nameIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIdx = c.getColumnIndex(OpenableColumns.SIZE)
                val n = if (nameIdx >= 0) c.getString(nameIdx) else null
                val s = if (sizeIdx >= 0) c.getLong(sizeIdx) else -1L
                if (!n.isNullOrEmpty()) return n to s
            }
        }
        val fallback = uri.lastPathSegment?.substringAfterLast('/')?.ifEmpty { null }
            ?: uri.toString()
        return fallback to -1L
    }

    private fun makePreview(markdown: String): String {
        // Strip common markdown punctuation so the snippet reads like a
        // summary rather than raw source — similar to Samsung's auto-summary.
        val cleaned = markdown
            .replace(Regex("^#{1,6}\\s+", RegexOption.MULTILINE), "")
            .replace(Regex("\\*\\*|\\*|~~|`"), "")
            .replace(Regex("\\[([^\\]]+)\\]\\([^)]+\\)"), "$1")
            .replace(Regex("^[-*+]\\s+", RegexOption.MULTILINE), "")
            .replace(Regex("^>\\s*", RegexOption.MULTILINE), "")
            .replace(Regex("\\s+"), " ")
            .trim()
        return cleaned.take(200)
    }

    private fun inject(markdown: String) {
        // JSONObject.quote gives us bullet-proof JS string escaping — mirrors
        // the JSONEncoder approach used on the macOS side.
        val md = JSONObject.quote(markdown)
        val base = JSONObject.quote("")
        webView.evaluateJavascript("setPlainStyle(${plainStyle.json()}); render($md, $base, $plainText);", null)
    }

    // -----------------------------------------------------------------
    // Empty state UI (welcome + recent files list)
    // -----------------------------------------------------------------

    private fun renderEmptyState() {
        toolbar.menu.findItem(R.id.action_search)?.isVisible = true
        applyBars(null)
        updateFabs(false)
        slidesWeb.visibility = View.GONE
        slides.release()
        val q = findViewById<android.widget.EditText>(R.id.filter_input).text.toString().trim().lowercase()
        val entries = recent.load().filter { q.isEmpty() || it.name.lowercase().contains(q) }
        recentList.removeAllViews()
        val lead = findViewById<TextView>(R.id.empty_lead)
        lead.visibility = if (entries.isEmpty()) View.VISIBLE else View.GONE
        if (entries.isEmpty()) return
        val inflater = LayoutInflater.from(this)
        fun dayStart(t: Long) = java.util.Calendar.getInstance().apply {
            timeInMillis = t; set(java.util.Calendar.HOUR_OF_DAY, 0); set(java.util.Calendar.MINUTE, 0)
            set(java.util.Calendar.SECOND, 0); set(java.util.Calendar.MILLISECOND, 0)
        }.timeInMillis
        val today = dayStart(System.currentTimeMillis())
        val day = 24L * 60 * 60 * 1000
        fun group(at: Long) = when {
            at >= today -> "TODAY"
            at >= today - day -> "YESTERDAY"
            else -> "EARLIER"
        }
        var lastGroup = ""
        entries.forEach { entry ->
            val g = group(entry.openedAt)
            if (g != lastGroup) {
                lastGroup = g
                (inflater.inflate(R.layout.item_section, recentList, false) as TextView).also { it.text = g; recentList.addView(it) }
            }
            val row = inflater.inflate(R.layout.item_recent, recentList, false)
            row.findViewById<TextView>(R.id.item_name).text = entry.name
            val icon = row.findViewById<android.widget.ImageView>(R.id.item_icon)
            val lower = entry.name.lowercase()
            val color = when {
                entry.preview == "PDF" || entry.preview.endsWith(" pages") || entry.preview == "1 page" || lower.endsWith(".pdf") -> R.color.qd_pdf
                lower.endsWith(".pptx") || lower.endsWith(".ppt") || entry.preview == "Slides" -> R.color.qd_slides
                lower.endsWith(".txt") -> R.color.qd_txt
                else -> R.color.qd_accent
            }
            icon.setImageResource(if (lower.endsWith(".txt")) R.drawable.ic_file else R.drawable.ic_file_text)
            icon.imageTintList = android.content.res.ColorStateList.valueOf(getColor(color))
            row.findViewById<TextView>(R.id.item_meta).text = if (entry.size > 0) humanSize(entry.size) else ""
            row.setOnClickListener { openUri(entry.uri, persistGrant = false) }
            recentList.addView(row)
        }
    }

    private fun humanSize(bytes: Long): String {
        val kb = bytes / 1024.0
        return when {
            bytes < 1024 -> "$bytes B"
            kb < 1024.0 -> String.format(Locale.US, "%.1f KB", kb)
            else -> String.format(Locale.US, "%.2f MB", kb / 1024.0)
        }
    }
}
