package com.quilldown.viewer

import android.annotation.SuppressLint
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/**
 * HWP / HWPX viewer. The page (assets/hwp/hwp.html + hwp.js) runs the rhwp engine (Rust compiled to WebAssembly) in a
 * WebView served from https://qd.local. Nothing is uploaded; the file is read from a private cache copy.
 */
class HwpViewer(private val context: Context, val web: WebView) {
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private val prefs = context.getSharedPreferences("hwp_prefs", Context.MODE_PRIVATE)
    private val docFile = File(context.cacheDir, "view.hwp")
    private var loaded = false
    private var pendingOpen: String? = null
    private var currentName = "document.hwp"
    private var currentKey = ""
    private var saveOut: java.io.OutputStream? = null
    private var saveExt = "hwp"
    private val saveTmp = File(context.cacheDir, "hwp-save.tmp")
    var dark = false
    var onPage: ((current: Int, total: Int) -> Unit)? = null

    /** True while there are edits that are not in the "-qd" copy yet. */
    var dirty = false
        private set

    /** When on, edits are saved into the "-qd" copy a few seconds after the last change. */
    var autoSave: Boolean
        get() = prefs.getString("auto", "0") == "1"
        set(v) { prefs.edit().putString("auto", if (v) "1" else "0").apply(); call("QDHwpEdit.setAuto($v);") }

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
                    if (path == "doc.hwp") {
                        WebResourceResponse("application/octet-stream", null, 200, "OK", mapOf("Cache-Control" to "no-store"), docFile.inputStream())
                    } else {
                        val rel = "hwp/" + path.ifEmpty { "hwp.html" }
                        val mime = when (path.substringAfterLast('.', "html")) {
                            "html" -> "text/html"; "js" -> "application/javascript"; "wasm" -> "application/wasm"; else -> "application/octet-stream"
                        }
                        WebResourceResponse(mime, if (mime.startsWith("text") || mime.contains("javascript")) "utf-8" else null, context.assets.open(rel))
                    }
                }.getOrNull()
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                loaded = true
                web.evaluateJavascript("document.documentElement.classList.toggle('dark', $dark);", null)
                pendingOpen?.let { web.evaluateJavascript(it, null); pendingOpen = null }
            }
        }
    }

    private fun call(js: String) { main.post { if (loaded) web.evaluateJavascript(js, null) } }

    /** Asks the page to write the copy now; [done] gets true when it is safe to go on (written, or nothing to write). */
    fun saveNow(done: (Boolean) -> Unit) {
        if (!loaded) { done(true); return }
        web.evaluateJavascript("QDHwpEdit.save(true).then(function (ok) { QD.saveFinished(ok); });", null)
        onSaveFinished = done
    }
    private var onSaveFinished: ((Boolean) -> Unit)? = null

    /** The app is leaving the document: write a pending automatic save now. */
    fun flush() = call("QDHwpEdit.flush();")

    fun open(uri: Uri, key: String, name: String, done: (String?) -> Unit) {
        currentName = name; currentKey = key; dirty = false
        io.execute {
            val ok = runCatching {
                context.contentResolver.openInputStream(uri)!!.use { i -> docFile.outputStream().use { o -> i.copyTo(o) } }
            }.isSuccess
            main.post {
                if (!ok) { done("Could not open this document"); return@post }
                val js = "QDHwp.open(${JSONObject().put("url", "/doc.hwp?" + System.nanoTime()).put("key", key)});"
                if (loaded) web.evaluateJavascript(js, null) else { pendingOpen = js; web.loadUrl("https://$HOST/hwp.html") }
                done(null)
            }
        }
    }

    fun copyOpenTo(dest: File) { io.execute { runCatching { docFile.copyTo(dest, overwrite = true) } } }

    // ---------------------------------------------------------------- save (-qd copy)

    private fun copyName(ext: String): String {
        val base = currentName.substringBeforeLast('.', currentName)
        val safe = base.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifEmpty { "document" }
        return (if (safe.endsWith("-qd")) safe else "$safe-qd") + "." + ext
    }

    /** Writes the finished temp file to Download/Quilldown/<name>-qd.<ext>, reusing the same entry on every save. */
    private fun writeCopy(ext: String): String? {
        val name = copyName(ext)
        if (Build.VERSION.SDK_INT < 29) {
            val dir = File(context.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS), "Quilldown").apply { mkdirs() }
            val f = File(dir, name)
            saveTmp.copyTo(f, overwrite = true)
            return f.absolutePath
        }
        val res = context.contentResolver
        val rel = Environment.DIRECTORY_DOWNLOADS + "/Quilldown/"
        val pref = "qdcopy_$currentKey" + "_" + ext
        var uri: Uri? = prefs.getString(pref, null)?.let { Uri.parse(it) }
        if (uri != null && res.query(uri, arrayOf(MediaStore.MediaColumns._ID), null, null, null)?.use { it.count } != 1) uri = null
        if (uri == null) {
            res.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, arrayOf(MediaStore.MediaColumns._ID),
                "${MediaStore.MediaColumns.DISPLAY_NAME}=? AND ${MediaStore.MediaColumns.RELATIVE_PATH}=?", arrayOf(name, rel), null)?.use {
                if (it.moveToFirst()) uri = ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, it.getLong(0))
            }
        }
        if (uri == null) {
            val v = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, if (ext == "hwpx") "application/hwp+zip" else "application/x-hwp")
                put(MediaStore.MediaColumns.RELATIVE_PATH, rel)
            }
            uri = res.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v)
        }
        val target = uri ?: return null
        prefs.edit().putString(pref, target.toString()).apply()
        res.openOutputStream(target, "wt")!!.use { o -> saveTmp.inputStream().use { it.copyTo(o) } }
        return "Download/Quilldown/$name"
    }

    inner class Bridge {
        @JavascriptInterface fun edited(d: Boolean) { dirty = d }
        @JavascriptInterface fun saveFinished(ok: Boolean) { main.post { val cb = onSaveFinished; onSaveFinished = null; cb?.invoke(ok) } }
        @JavascriptInterface fun saveBegin(ext: String) {
            runCatching { saveOut?.close() }
            saveExt = if (ext == "hwpx") "hwpx" else "hwp"
            saveOut = runCatching { saveTmp.outputStream() }.getOrNull()
        }
        @JavascriptInterface fun saveChunk(b64: String) {
            val o = saveOut ?: return
            runCatching { o.write(Base64.decode(b64, Base64.DEFAULT)) }.onFailure { runCatching { o.close() }; saveOut = null }
        }
        @JavascriptInterface fun saveEnd(manual: Boolean) {
            val ok0 = saveOut != null
            runCatching { saveOut?.close() }; saveOut = null
            io.execute {
                val where = if (ok0) runCatching { writeCopy(saveExt) }.getOrNull() else null
                main.post {
                    call("QDHwpEdit.saveResult(${where != null}, ${JSONObject.quote(where ?: "")});")
                    if (manual) Toast.makeText(context, if (where != null) "Saved: $where" else "Could not save the copy", Toast.LENGTH_SHORT).show()
                    else if (where == null) Toast.makeText(context, "Auto-save failed", Toast.LENGTH_SHORT).show()
                }
            }
        }
        @JavascriptInterface fun getPref(k: String): String = prefs.getString(k, "") ?: ""
        @JavascriptInterface fun setPref(k: String, v: String) { prefs.edit().putString(k, v).apply() }
        @JavascriptInterface fun pageChanged(i: Int, n: Int) { main.post { onPage?.invoke(i, n) } }
        @JavascriptInterface fun toast(t: String) { main.post { Toast.makeText(context, t, Toast.LENGTH_SHORT).show() } }
    }

    companion object { const val HOST = "qd.local" }
}
