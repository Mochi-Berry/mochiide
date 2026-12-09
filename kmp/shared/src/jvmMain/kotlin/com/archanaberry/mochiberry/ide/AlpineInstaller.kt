package com.archanaberry.mochiberry.ide

import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.file.Files
import java.nio.file.Paths
import java.security.MessageDigest
import java.util.zip.GZIPInputStream

/**
 * Downloads, verifies and unpacks the Alpine minirootfs (runs on Android and desktop JVMs).
 * Only java.* APIs available on Android 8+ (API 26) are used.
 */
class AlpineInstaller(
    private val rootfs: File,
    private val cacheDir: File,
    private val mirror: String = AlpineRelease.DEFAULT_MIRROR,
    private val log: (String) -> Unit = {}
) {
    val readyMarker: File get() = File(rootfs, "etc/mochi-ide-ready")
    val isExtracted: Boolean get() = File(rootfs, "bin/busybox").exists() || File(rootfs, "bin/sh").exists()

    fun resolve(arch: CpuArch, branch: String = AlpineRelease.DEFAULT_BRANCH): AlpineArtifact {
        val yaml = httpGetText(AlpineRelease.indexUrl(arch, branch, mirror))
        return AlpineRelease.parseMinirootfs(yaml, branch)
            ?: throw IOException("No alpine-minirootfs entry for ${arch.alpine} in $branch")
    }

    /** Download (verified) + extract. Idempotent: an existing rootfs is left untouched. */
    fun install(arch: CpuArch, onProgress: (Long, Long) -> Unit = { _, _ -> }): File {
        if (isExtracted) return rootfs
        val artifact = resolve(arch)
        log("Alpine ${artifact.version} (${artifact.arch}): ${artifact.file}")
        cacheDir.mkdirs()
        val archive = File(cacheDir, artifact.file)
        if (!archive.exists() || sha256(archive) != artifact.sha256) {
            download(artifact.url(mirror), archive, artifact.size, onProgress)
            val got = sha256(archive)
            if (got != artifact.sha256) {
                archive.delete()
                throw IOException("Checksum mismatch for ${artifact.file}: expected ${artifact.sha256}, got $got")
            }
        }
        val staging = File(rootfs.parentFile, rootfs.name + ".partial")
        staging.deleteRecursively()
        staging.mkdirs()
        archive.inputStream().use { TarGz.extract(it, staging) }
        if (!staging.renameTo(rootfs)) throw IOException("Could not move rootfs into place")
        archive.delete() // the archive is only a download cache
        log("Alpine rootfs ready at ${rootfs.absolutePath}")
        return rootfs
    }

    private fun download(url: String, target: File, expected: Long, onProgress: (Long, Long) -> Unit) {
        val tmp = File(target.parentFile, target.name + ".part")
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 20000
            readTimeout = 60000
            instanceFollowRedirects = true
        }
        try {
            if (conn.responseCode !in 200..299) throw IOException("HTTP ${conn.responseCode} for $url")
            val total = if (conn.contentLengthLong > 0) conn.contentLengthLong else expected
            BufferedInputStream(conn.inputStream).use { input ->
                FileOutputStream(tmp).use { out ->
                    val buf = ByteArray(64 * 1024)
                    var done = 0L
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        done += n
                        onProgress(done, total)
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
        if (target.exists()) target.delete()
        if (!tmp.renameTo(target)) throw IOException("Could not finalize download")
    }

    companion object {
        fun httpGetText(url: String): String {
            val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 20000
                readTimeout = 30000
            }
            try {
                if (conn.responseCode !in 200..299) throw IOException("HTTP ${conn.responseCode} for $url")
                return conn.inputStream.bufferedReader().use { it.readText() }
            } finally {
                conn.disconnect()
            }
        }

        fun sha256(file: File): String {
            val md = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    md.update(buf, 0, n)
                }
            }
            return md.digest().joinToString("") { "%02x".format(it) }
        }
    }
}

/**
 * Minimal ustar/GNU tar.gz extractor: regular files, directories, symlinks, hard links (copied,
 * since app storage forbids hard links), executable bits, GNU long names and PAX paths.
 * Rejects entries that would escape the destination (path traversal).
 */
private class CountingInputStream(private val inner: InputStream, private val onBytes: (Long) -> Unit) : InputStream() {
    private var count = 0L
    private var lastReport = 0L
    private fun add(n: Int) {
        if (n <= 0) return
        count += n
        if (count - lastReport >= 256 * 1024) {
            lastReport = count
            onBytes(count)
        }
    }
    override fun read(): Int = inner.read().also { if (it >= 0) add(1) }
    override fun read(b: ByteArray, off: Int, len: Int): Int = inner.read(b, off, len).also { add(it) }
    override fun close() = inner.close()
}

object TarGz {
    /** [onBytes] receives the number of COMPRESSED bytes consumed so far (for a progress bar). */
    fun extract(input: InputStream, dest: File, onBytes: (Long) -> Unit = {}) {
        val root = dest.canonicalFile
        val counting = CountingInputStream(BufferedInputStream(input, 256 * 1024), onBytes)
        val tar = GZIPInputStream(counting, 64 * 1024)
        val header = ByteArray(512)
        var longName: String? = null
        var longLink: String? = null
        while (true) {
            if (!readFully(tar, header)) break
            if (header.all { it == 0.toByte() }) break
            val size = parseOctal(header, 124, 12)
            val type = header[156].toInt().toChar()
            val mode = parseOctal(header, 100, 8).toInt()
            var name = longName ?: cString(header, 0, 100).let { n ->
                val prefix = cString(header, 345, 155)
                if (prefix.isNotEmpty()) "$prefix/$n" else n
            }
            val link = longLink ?: cString(header, 157, 100)
            longName = null
            longLink = null
            when (type) {
                'L' -> { longName = String(readBytes(tar, size), Charsets.UTF_8).trimEnd('\u0000'); skipPadding(tar, size); continue }
                'K' -> { longLink = String(readBytes(tar, size), Charsets.UTF_8).trimEnd('\u0000'); skipPadding(tar, size); continue }
                'x' -> {
                    val pax = String(readBytes(tar, size), Charsets.UTF_8)
                    skipPadding(tar, size)
                    paxValue(pax, "path")?.let { longName = it }
                    paxValue(pax, "linkpath")?.let { longLink = it }
                    continue
                }
                'g' -> { skip(tar, size); skipPadding(tar, size); continue }
            }
            name = name.removePrefix("./")
            if (name.isEmpty()) { skip(tar, size); skipPadding(tar, size); continue }
            val out = File(root, name)
            val canonical = out.canonicalFile
            if (canonical != root && !canonical.path.startsWith(root.path + File.separator)) {
                throw IOException("Blocked unsafe tar entry: $name")
            }
            when (type) {
                '5' -> out.mkdirs()
                '2' -> {
                    out.parentFile?.mkdirs()
                    if (out.exists() || Files.isSymbolicLink(out.toPath())) out.delete()
                    Files.createSymbolicLink(out.toPath(), Paths.get(link))
                }
                '1' -> {
                    // Hard links are not allowed in app storage, and copying them bloats the
                    // rootfs (git has dozens of links to one 3 MB binary): use a relative symlink.
                    val target = File(root, link.removePrefix("./")).toPath()
                    out.parentFile?.mkdirs()
                    if (out.exists() || Files.isSymbolicLink(out.toPath())) out.delete()
                    Files.createSymbolicLink(out.toPath(), out.toPath().parent.relativize(target))
                }
                '0', '\u0000', '7' -> {
                    out.parentFile?.mkdirs()
                    FileOutputStream(out).use { fos -> copyN(tar, fos, size) }
                    applyMode(out, mode)
                }
                else -> skip(tar, size) // devices/fifos are not needed (proot binds /dev)
            }
            skipPadding(tar, size)
        }
    }

    private fun applyMode(f: File, mode: Int) {
        if (mode and 0b001_001_001 != 0) f.setExecutable(true, false)
        f.setReadable(true, false)
        if (mode and 0b010_000_000 != 0) f.setWritable(true, true)
    }

    private fun paxValue(pax: String, key: String): String? =
        pax.lineSequence().mapNotNull { line ->
            val sp = line.indexOf(' ')
            if (sp < 0) null else line.substring(sp + 1)
        }.firstOrNull { it.startsWith("$key=") }?.substringAfter("=")

    private fun cString(b: ByteArray, off: Int, len: Int): String {
        var end = off
        while (end < off + len && b[end] != 0.toByte()) end++
        return String(b, off, end - off, Charsets.UTF_8)
    }

    private fun parseOctal(b: ByteArray, off: Int, len: Int): Long {
        if ((b[off].toInt() and 0x80) != 0) { // GNU base-256 for large sizes
            var v = 0L
            for (i in off + 1 until off + len) v = (v shl 8) or (b[i].toLong() and 0xff)
            return v
        }
        val s = cString(b, off, len).trim()
        return if (s.isEmpty()) 0 else s.toLong(8)
    }

    private fun readFully(input: InputStream, buf: ByteArray): Boolean {
        var read = 0
        while (read < buf.size) {
            val n = input.read(buf, read, buf.size - read)
            if (n < 0) return if (read == 0) false else throw IOException("Truncated tar header")
            read += n
        }
        return true
    }

    private fun readBytes(input: InputStream, size: Long): ByteArray {
        val buf = ByteArray(size.toInt())
        if (!readFully(input, buf)) throw IOException("Truncated tar entry")
        return buf
    }

    private fun copyN(input: InputStream, out: java.io.OutputStream, size: Long) {
        val buf = ByteArray(64 * 1024)
        var left = size
        while (left > 0) {
            val n = input.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
            if (n < 0) throw IOException("Truncated tar data")
            out.write(buf, 0, n)
            left -= n
        }
    }

    private fun skip(input: InputStream, size: Long) {
        var left = size
        val buf = ByteArray(8192)
        while (left > 0) {
            val n = input.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
            if (n < 0) throw IOException("Truncated tar data")
            left -= n
        }
    }

    private fun skipPadding(input: InputStream, size: Long) {
        val pad = ((512 - (size % 512)) % 512)
        skip(input, pad)
    }
}
