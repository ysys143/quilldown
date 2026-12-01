package com.quilldown.viewer

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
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
    var dark = false
    var onPage: ((current: Int, total: Int) -> Unit)? = null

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

    fun open(uri: Uri, key: String, done: (String?) -> Unit) {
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

    inner class Bridge {
        @JavascriptInterface fun getPref(k: String): String = prefs.getString(k, "") ?: ""
        @JavascriptInterface fun setPref(k: String, v: String) { prefs.edit().putString(k, v).apply() }
        @JavascriptInterface fun pageChanged(i: Int, n: Int) { main.post { onPage?.invoke(i, n) } }
        @JavascriptInterface fun toast(t: String) { main.post { Toast.makeText(context, t, Toast.LENGTH_SHORT).show() } }
    }

    companion object { const val HOST = "qd.local" }
}
