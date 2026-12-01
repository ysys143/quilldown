package com.quilldown.viewer

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.pdf.PdfDocument
import android.net.Uri
import android.provider.MediaStore
import android.content.ContentValues
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.util.concurrent.Executors

/**
 * PDF viewer built on pdf.js (bundled in assets/pdfjs, no network). The page is served from the fake origin
 * https://qd.local so the pdf.js worker and the document load same-origin. Find, page jump, bookmarks and markup
 * (highlighter, pen, pencil, eraser) live in viewer.html / pdfview.js; bookmarks and markup are saved per
 * document in SharedPreferences. Sharing is done here (original file, or pages flattened with the markup).
 */
class PdfViewer(private val context: Context, val web: WebView) {
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private val prefs = context.getSharedPreferences("pdf_state", Context.MODE_PRIVATE)
    private val docFile = File(context.cacheDir, "view.pdf")
    private var loaded = false
    private var loading = false
    private var pendingOpen: String? = null
    private var currentName = "document.pdf"
    private var flat: PdfDocument? = null
    private var currentKey = ""
    private var saveOut: java.io.OutputStream? = null
    private val saveTmp = File(context.cacheDir, "save.tmp")

    /** When on, markup is saved into the "-qd" copy in the background a few seconds after the last change. */
    var autoSave: Boolean
        get() = prefs.getBoolean("auto_save", false)
        set(v) { prefs.edit().putBoolean("auto_save", v).apply(); call("QDPdf.setAuto($v);") }

    var onPage: ((current: Int, total: Int) -> Unit)? = null
    /** Called with true when the page now in view is bookmarked. */
    var onMark: ((Boolean) -> Unit)? = null
    var pageCount = 0
        private set

    @SuppressLint("SetJavaScriptEnabled")
    fun setup() {
        with(web.settings) { javaScriptEnabled = true; domStorageEnabled = true; setSupportZoom(false) }
        web.addJavascriptInterface(Bridge(), "QD")
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val url = request.url
                if (url.host != HOST) return null
                val path = url.path.orEmpty().trimStart('/')
                return runCatching {
                    if (path == "doc.pdf") {
                        WebResourceResponse("application/pdf", null, 200, "OK", mapOf("Cache-Control" to "no-store"), docFile.inputStream())
                    } else {
                        val mime = when (path.substringAfterLast('.')) {
                            "html" -> "text/html"; "js" -> "application/javascript"; else -> "application/octet-stream"
                        }
                        val rel = if (path.isEmpty()) "pdfjs/viewer.html" else if (path == "viewer.html" || path == "pdfview.js") "pdfjs/$path" else path
                        WebResourceResponse(mime, "utf-8", context.assets.open(rel))
                    }
                }.getOrNull()
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                loaded = true
                loading = false
                pendingOpen?.let { call(it); pendingOpen = null }
            }
        }
    }

    private fun call(js: String) = web.evaluateJavascript(js, null)

    private fun load() {
        if (loaded || loading) return
        loading = true
        web.loadUrl("https://$HOST/viewer.html")
    }

    /** Loads the viewer page (pdf.js and its worker) ahead of time, so opening a PDF only has to read the file. */
    fun warmup() = load()

    /** Copies [uri] into the cache, then opens it. [done] gets null on success or a message. */
    fun open(uri: Uri, name: String, key: String = uri.toString(), done: (String?) -> Unit) {
        currentName = name
        val t0 = System.currentTimeMillis()
        load()
        io.execute {
            var qd = false
            val ok = runCatching {
                context.contentResolver.openInputStream(uri)!!.use { i -> docFile.outputStream().use { o -> qd = copyFindingMarkup(i, o) } }
            }.isSuccess
            main.post {
                if (!ok) { done("Could not open this PDF"); return@post }
                val stateKey = "k" + key.hashCode()
                currentKey = stateKey
                val opts = JSONObject().put("url", "/doc.pdf?" + System.nanoTime()).put("key", stateKey).put("auto", autoSave).put("qd", qd).put("t0", t0)
                val js = "QDPdf.open($opts);"
                if (loaded) call(js) else { pendingOpen = js; load() }
                done(null)
            }
        }
    }

    /**
     * Copies [input] to [out] and reports whether the bytes contain "(Quilldown)", the author tag of the markup this app
     * saves into a "-qd" copy. Only such a file has to go through the markup split when it opens.
     */
    private fun copyFindingMarkup(input: java.io.InputStream, out: java.io.OutputStream): Boolean {
        val buf = ByteArray(1 shl 16)
        var m = 0
        var found = false
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            if (!found) for (k in 0 until n) {
                val b = buf[k]
                m = if (b == TAG[m]) m + 1 else if (b == TAG[0]) 1 else 0
                if (m == TAG.size) { found = true; break }
            }
            out.write(buf, 0, n)
        }
        return found
    }

    // ---------------------------------------------------------------- save (-qd copy)

    /** Copies the currently open PDF (as read from the source) to [dest], if it is small enough. */
    fun copyOpenTo(dest: File) {
        if (docFile.length() > RecentFilesStore.MAX_COPY_BYTES) return
        io.execute { runCatching { docFile.copyTo(dest, overwrite = true) } }
    }

    fun saveNow() = call("QDPdf.saveNow(true);")
    fun toggleBookmark() = call("QDPdf.toggleMark();")
    fun showBookmarks() = call("QDPdf.showList();")

    /** Called when the app goes to the background: pushes out a pending automatic save. */
    fun flush() = call("QDPdf.flush();")

    private fun copyName(): String {
        val base = currentName.removeSuffix(".pdf").removeSuffix(".PDF")
        val safe = base.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifEmpty { "document" }
        return if (safe.endsWith("-qd")) "$safe.pdf" else "$safe-qd.pdf"
    }

    /** Writes the finished temp file to Downloads/Quilldown/<name>-qd.pdf, reusing the same entry on every save. */
    private fun writeCopy(): String? {
        val name = copyName()
        if (Build.VERSION.SDK_INT < 29) {
            val dir = File(context.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS), "Quilldown").apply { mkdirs() }
            val f = File(dir, name)
            saveTmp.copyTo(f, overwrite = true)
            return f.absolutePath
        }
        val res = context.contentResolver
        val rel = Environment.DIRECTORY_DOWNLOADS + "/Quilldown/"
        val pref = "qdcopy_$currentKey"
        var uri: Uri? = prefs.getString(pref, null)?.let { Uri.parse(it) }
        if (uri != null && res.query(uri, arrayOf(MediaStore.MediaColumns._ID), null, null, null)?.use { it.count } != 1) uri = null
        if (uri == null) {
            res.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, arrayOf(MediaStore.MediaColumns._ID),
                "${MediaStore.MediaColumns.DISPLAY_NAME}=? AND ${MediaStore.MediaColumns.RELATIVE_PATH}=?", arrayOf(name, rel), null)?.use {
                if (it.moveToFirst()) uri = android.content.ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, it.getLong(0))
            }
        }
        if (uri == null) {
            val v = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf")
                put(MediaStore.MediaColumns.RELATIVE_PATH, rel)
            }
            uri = res.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v)
        }
        val target = uri ?: return null
        prefs.edit().putString(pref, target.toString()).apply()
        res.openOutputStream(target, "wt")!!.use { o -> saveTmp.inputStream().use { it.copyTo(o) } }
        return "Download/Quilldown/$name"
    }

    // ---------------------------------------------------------------- share

    /** Shares the PDF file as it is (without markup). */
    fun shareOriginal() {
        val file = shareFile(currentName)
        runCatching { docFile.copyTo(file, overwrite = true) }.onFailure { toast("Could not share"); return }
        send(file)
    }

    /** Asks the page to render every page with its markup, then builds a new PDF from those images and shares it. */
    fun shareWithMarkup() {
        toast("Preparing...")
        flat = PdfDocument()
        call("QDPdf.exportFlat();")
    }

    private fun shareFile(name: String): File {
        val dir = File(context.cacheDir, "share").apply { mkdirs() }
        val safe = name.replace(Regex("[^A-Za-z0-9._ -]"), "_").ifEmpty { "document.pdf" }
        return File(dir, if (safe.lowercase().endsWith(".pdf")) safe else "$safe.pdf")
    }

    private fun send(file: File) {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
        val i = Intent(Intent.ACTION_SEND).apply {
            type = "application/pdf"
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(Intent.createChooser(i, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun toast(t: String) = main.post { Toast.makeText(context, t, Toast.LENGTH_SHORT).show() }

    inner class Bridge {
        @JavascriptInterface fun loadState(key: String): String = prefs.getString(key, "") ?: ""
        @JavascriptInterface fun saveState(key: String, json: String) { prefs.edit().putString(key, json).apply() }
        @JavascriptInterface fun pageChanged(cur: Int, total: Int) { pageCount = total; main.post { onPage?.invoke(cur, total) } }
        @JavascriptInterface fun markState(on: Boolean) { main.post { onMark?.invoke(on) } }
        @JavascriptInterface fun toast(t: String) { this@PdfViewer.toast(t) }

        @JavascriptInterface fun saveBegin() { runCatching { saveOut?.close() }; saveOut = runCatching { saveTmp.outputStream() }.getOrNull() }
        @JavascriptInterface fun saveChunk(b64: String) {
            val o = saveOut ?: return
            runCatching { o.write(Base64.decode(b64, Base64.DEFAULT)) }.onFailure { runCatching { o.close() }; saveOut = null }
        }
        @JavascriptInterface fun saveEnd(manual: Boolean) {
            val ok0 = saveOut != null
            runCatching { saveOut?.close() }; saveOut = null
            io.execute {
                val where = if (ok0) runCatching { writeCopy() }.getOrNull() else null
                main.post {
                    call("QDPdf.saveResult(${where != null});")
                    if (manual) toast(if (where != null) "Saved: $where" else "Could not save the copy")
                    else if (where == null) toast("Auto-save failed")
                }
            }
        }

        @JavascriptInterface fun exportPage(index: Int, total: Int, jpegBase64: String, w: Int, h: Int) {
            val doc = flat ?: return
            val bytes = Base64.decode(jpegBase64, Base64.DEFAULT)
            val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return
            val page = doc.startPage(PdfDocument.PageInfo.Builder(w, h, index + 1).create())
            page.canvas.drawBitmap(bmp, 0f, 0f, null)
            doc.finishPage(page)
            bmp.recycle()
        }

        @JavascriptInterface fun exportDone() {
            val doc = flat ?: return
            flat = null
            val base = currentName.removeSuffix(".pdf").removeSuffix(".PDF")
            val file = shareFile("$base-markup.pdf")
            val ok = runCatching { file.outputStream().use { doc.writeTo(it) } }.isSuccess
            doc.close()
            main.post { if (ok) send(file) else toast("Could not share") }
        }
    }

    fun close() { call("1;") }

    companion object {
        const val HOST = "qd.local"
        private val TAG = "(Quilldown)".toByteArray(Charsets.ISO_8859_1)
    }
}
