package com.archanaberry.mochiberry.ide.android

import android.database.Cursor
import android.database.MatrixCursor
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract.Document
import android.provider.DocumentsContract.Root
import android.provider.DocumentsProvider
import android.webkit.MimeTypeMap
import com.archanaberry.mochiberry.ide.MochiIde
import java.io.File
import java.io.FileNotFoundException

/**
 * Shows the app's private storage in the system Files app (DocumentsUI) and in every file picker:
 *
 *   Mochi IDE
 *   ├── alpine/      the Alpine rootfs used by proot (/ inside the terminal; /root is the home)
 *   ├── projects/    projects kept in app storage (when "All files access" is not granted)
 *   └── boot.log ...
 *
 * so files can be copied in and out of the Linux userland without adb or root. Projects on shared
 * storage (/sdcard/mochiide) are already visible to DocumentsUI as normal files.
 * Document ids are absolute paths below [base]; anything outside it is rejected.
 */
class MochiDocumentsProvider : DocumentsProvider() {

    private val base: File by lazy { context!!.filesDir.canonicalFile }

    private val rootColumns = arrayOf(
        Root.COLUMN_ROOT_ID, Root.COLUMN_FLAGS, Root.COLUMN_ICON, Root.COLUMN_TITLE,
        Root.COLUMN_SUMMARY, Root.COLUMN_DOCUMENT_ID, Root.COLUMN_MIME_TYPES, Root.COLUMN_AVAILABLE_BYTES
    )
    private val docColumns = arrayOf(
        Document.COLUMN_DOCUMENT_ID, Document.COLUMN_MIME_TYPE, Document.COLUMN_DISPLAY_NAME,
        Document.COLUMN_LAST_MODIFIED, Document.COLUMN_FLAGS, Document.COLUMN_SIZE
    )

    override fun onCreate(): Boolean = true

    override fun queryRoots(projection: Array<out String>?): Cursor =
        MatrixCursor(projection ?: rootColumns).apply {
            newRow().apply {
                add(Root.COLUMN_ROOT_ID, "mochi-ide")
                add(Root.COLUMN_FLAGS, Root.FLAG_SUPPORTS_CREATE or Root.FLAG_SUPPORTS_IS_CHILD or Root.FLAG_LOCAL_ONLY)
                add(Root.COLUMN_ICON, R_ICON)
                add(Root.COLUMN_TITLE, MochiIde.NAME)
                add(Root.COLUMN_SUMMARY, "Alpine Linux userland and app files")
                add(Root.COLUMN_DOCUMENT_ID, idOf(base))
                add(Root.COLUMN_MIME_TYPES, "*/*")
                add(Root.COLUMN_AVAILABLE_BYTES, base.freeSpace)
            }
        }

    override fun queryDocument(documentId: String, projection: Array<out String>?): Cursor =
        MatrixCursor(projection ?: docColumns).apply { addFile(this, fileOf(documentId)) }

    override fun queryChildDocuments(parentDocumentId: String, projection: Array<out String>?, sortOrder: String?): Cursor {
        val dir = fileOf(parentDocumentId)
        return MatrixCursor(projection ?: docColumns).apply {
            dir.listFiles()?.sortedBy { it.name.lowercase() }?.forEach { addFile(this, it) }
        }
    }

    override fun openDocument(documentId: String, mode: String, signal: CancellationSignal?): ParcelFileDescriptor =
        ParcelFileDescriptor.open(fileOf(documentId), ParcelFileDescriptor.parseMode(mode))

    override fun isChildDocument(parentDocumentId: String, documentId: String): Boolean =
        documentId.startsWith(parentDocumentId.trimEnd('/') + "/")

    override fun createDocument(parentDocumentId: String, mimeType: String, displayName: String): String {
        val parent = fileOf(parentDocumentId)
        var target = File(parent, safeName(displayName))
        var n = 1
        while (target.exists()) {
            val dot = displayName.lastIndexOf('.')
            val stem = if (dot > 0) displayName.substring(0, dot) else displayName
            val ext = if (dot > 0) displayName.substring(dot) else ""
            target = File(parent, safeName("$stem ($n)$ext"))
            n++
        }
        val ok = if (mimeType == Document.MIME_TYPE_DIR) target.mkdir() else target.createNewFile()
        if (!ok) throw FileNotFoundException("Could not create ${target.path}")
        return idOf(target)
    }

    override fun deleteDocument(documentId: String) {
        val f = fileOf(documentId)
        if (f == base || !f.deleteRecursively()) throw FileNotFoundException("Could not delete $documentId")
    }

    override fun renameDocument(documentId: String, displayName: String): String {
        val f = fileOf(documentId)
        val target = File(f.parentFile, safeName(displayName))
        if (f == base || !f.renameTo(target)) throw FileNotFoundException("Could not rename $documentId")
        return idOf(target)
    }

    override fun getDocumentType(documentId: String): String = mimeOf(fileOf(documentId))

    /* ---------------- helpers ---------------- */

    private fun addFile(cursor: MatrixCursor, f: File) {
        var flags = 0
        val writable = f.canWrite() && f != base
        if (f.isDirectory) {
            if (f.canWrite()) flags = flags or Document.FLAG_DIR_SUPPORTS_CREATE
        } else if (f.canWrite()) {
            flags = flags or Document.FLAG_SUPPORTS_WRITE
        }
        if (writable) flags = flags or Document.FLAG_SUPPORTS_DELETE or Document.FLAG_SUPPORTS_RENAME
        cursor.newRow().apply {
            add(Document.COLUMN_DOCUMENT_ID, idOf(f))
            add(Document.COLUMN_MIME_TYPE, mimeOf(f))
            add(Document.COLUMN_DISPLAY_NAME, if (f == base) MochiIde.NAME else f.name)
            add(Document.COLUMN_LAST_MODIFIED, f.lastModified())
            add(Document.COLUMN_FLAGS, flags)
            add(Document.COLUMN_SIZE, if (f.isFile) f.length() else null)
        }
    }

    private fun idOf(f: File): String = f.absolutePath

    /** Resolves an id to a file below [base]; symlinks inside the rootfs are not followed out. */
    private fun fileOf(id: String): File {
        val f = File(id).absoluteFile
        val path = f.path
        if (path != base.path && !path.startsWith(base.path + "/")) throw FileNotFoundException("Outside Mochi IDE storage: $id")
        if (path.split('/').any { it == ".." }) throw FileNotFoundException("Invalid path: $id")
        return f
    }

    private fun safeName(name: String): String = name.replace('/', '_').ifBlank { "untitled" }

    private fun mimeOf(f: File): String {
        if (f.isDirectory) return Document.MIME_TYPE_DIR
        val ext = f.name.substringAfterLast('.', "").lowercase()
        return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
            ?: when (ext) {
                "js", "mjs", "cjs", "ts", "kt", "kts", "sh", "c", "h", "md", "yml", "yaml", "toml", "log" -> "text/plain"
                else -> "application/octet-stream"
            }
    }

    private companion object {
        val R_ICON = R.mipmap.ic_launcher
    }
}
