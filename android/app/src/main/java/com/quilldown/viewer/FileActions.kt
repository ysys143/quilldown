package com.quilldown.viewer

import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.MediaStore
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileNotFoundException

/**
 * Share, rename and delete for the files in the Recent list. These act on the real file. Android only allows that when the
 * app holds write access to it (the file picker grants it for files picked from now on); otherwise the result says so and
 * the caller tells the user instead of failing silently.
 */
object FileActions {

    sealed class Outcome {
        /** Done. For a rename, [uri] is the file's address afterwards (it can change). */
        data class Done(val uri: Uri) : Outcome()
        /** Android does not let this app change the file (read-only access). */
        object Denied : Outcome()
        data class Failed(val reason: String) : Outcome()
    }

    private fun isDocument(context: Context, uri: Uri) =
        runCatching { DocumentsContract.isDocumentUri(context, uri) }.getOrDefault(false)

    /** A new name keeps the old extension when the user typed none. Returns null when the name is not usable. */
    fun cleanName(old: String, typed: String): String? {
        var n = typed.trim().trimEnd('.')
        if (n.isEmpty() || n.any { it == '/' || it == '\\' || it == ':' || it == '*' || it == '?' || it == '"' || it == '<' || it == '>' || it == '|' || it.code < 32 }) return null
        val ext = old.substringAfterLast('.', "")
        if (ext.isNotEmpty() && !n.substringAfterLast('.', "").equals(ext, ignoreCase = true) && !n.contains('.')) n = "$n.$ext"
        return n
    }

    fun rename(context: Context, uri: Uri, newName: String): Outcome = try {
        val cr = context.contentResolver
        val out: Uri? = if (isDocument(context, uri)) DocumentsContract.renameDocument(cr, uri, newName)
        else if (cr.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.DISPLAY_NAME, newName) }, null, null) > 0) uri else null
        if (out != null) Outcome.Done(out) else Outcome.Denied
    } catch (e: SecurityException) {
        android.util.Log.w("Quilldown", "rename denied for $uri", e); Outcome.Denied
    } catch (e: UnsupportedOperationException) {
        android.util.Log.w("Quilldown", "rename unsupported for $uri", e); Outcome.Denied
    } catch (e: Exception) {
        android.util.Log.w("Quilldown", "rename failed for $uri", e); Outcome.Failed(e.message ?: e.javaClass.simpleName)
    }

    /**
     * Replaces the whole file with [text] (UTF-8). "wt" truncates first; "w" alone can leave the old tail behind on some
     * providers when the new text is shorter. A read-only grant ends as [Outcome.Denied] so the caller can ask for access.
     */
    fun writeText(context: Context, uri: Uri, text: String): Outcome = try {
        val bytes = text.toByteArray(Charsets.UTF_8)
        val out = context.contentResolver.openOutputStream(uri, "wt") ?: throw FileNotFoundException("no stream")
        out.use { it.write(bytes); it.flush() }
        Outcome.Done(uri)
    } catch (e: SecurityException) {
        android.util.Log.w("Quilldown", "write denied for $uri", e); Outcome.Denied
    } catch (e: UnsupportedOperationException) {
        android.util.Log.w("Quilldown", "write unsupported for $uri", e); Outcome.Denied
    } catch (e: FileNotFoundException) {
        // Providers report a missing write grant this way too.
        android.util.Log.w("Quilldown", "write not allowed for $uri", e); Outcome.Denied
    } catch (e: Exception) {
        android.util.Log.w("Quilldown", "write failed for $uri", e); Outcome.Failed(e.message ?: e.javaClass.simpleName)
    }

    fun delete(context: Context, uri: Uri): Outcome = try {
        val cr = context.contentResolver
        val ok = if (isDocument(context, uri)) DocumentsContract.deleteDocument(cr, uri) else cr.delete(uri, null, null) > 0
        if (ok) Outcome.Done(uri) else Outcome.Denied
    } catch (e: FileNotFoundException) {
        Outcome.Done(uri)   // already gone
    } catch (e: SecurityException) {
        Outcome.Denied
    } catch (e: UnsupportedOperationException) {
        Outcome.Denied
    } catch (e: Exception) {
        Outcome.Failed(e.message ?: e.javaClass.simpleName)
    }

    private fun mimeFor(name: String) = when (name.substringAfterLast('.', "").lowercase()) {
        "md", "markdown", "mdown", "mkd" -> "text/markdown"
        "txt" -> "text/plain"
        "pdf" -> "application/pdf"
        "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        "hwp" -> "application/x-hwp"
        "hwpx" -> "application/hwp+zip"
        else -> "application/octet-stream"
    }

    /** Opens the share sheet for the file. Uses the original when it can still be read, else the private copy. */
    fun share(context: Context, uri: Uri, name: String, cached: File): Boolean {
        val readable = runCatching { context.contentResolver.openInputStream(uri)?.use { true } }.getOrNull() == true
        val stream: Uri = when {
            readable -> uri
            cached.exists() -> {
                val dir = File(context.cacheDir, "share").apply { mkdirs() }
                val f = File(dir, name.replace(Regex("[^A-Za-z0-9._ -]"), "_").ifEmpty { "document" })
                cached.copyTo(f, overwrite = true)
                FileProvider.getUriForFile(context, "${context.packageName}.files", f)
            }
            else -> return false
        }
        val i = Intent(Intent.ACTION_SEND).apply {
            type = mimeFor(name)
            putExtra(Intent.EXTRA_STREAM, stream)
            putExtra(Intent.EXTRA_TITLE, name)
            clipData = ClipData.newRawUri(name, stream)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(Intent.createChooser(i, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return true
    }
}
