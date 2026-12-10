package com.archanaberry.mochiberry.ide.server

import java.io.File

/**
 * Kotlin port of src/server/frontendCache.js: the workbench (public/) is EMBEDDED in the binary
 * as resources under /web, and bundled in memory (CSS + JS modules inlined into one HTML page).
 * The file lists come from frontendCache.js at build time (web/bundle-manifest.txt), so both
 * servers always bundle the same modules. --ui-dir <public> serves a folder on disk instead
 * (development); Delete cache / flush rebuilds the bundle.
 */
class Frontend(private val uiDir: File?, val version: String) {
    private val cache = HashMap<String, ByteArray?>()
    private val lock = Any()
    @Volatile var buildId = ""; private set
    @Volatile var builtAt = 0L; private set
    @Volatile var buildMs = 0L; private set
    private var cssBundle = ""
    private var jsBundle = ""
    private var manifest: Pair<List<String>, List<String>> = readManifest()

    init { build() }

    /**
     * With --ui-dir the files come from disk, so the module list must too: re-read
     * <ui-dir>/../src/server/frontendCache.js (falls back to the embedded manifest). Otherwise a
     * module added after this binary was built (e.g. services/touchTiming) is never bundled and
     * "Delete cache" ends in "MBBIDE module not found".
     */
    private fun liveManifest(): Pair<List<String>, List<String>>? {
        val js = uiDir?.absoluteFile?.parentFile?.resolve("src/server/frontendCache.js")
            ?.takeIf { it.isFile }?.readText() ?: return null
        fun list(name: String): List<String>? =
            Regex("const $name = \\[(.*?)\\];", RegexOption.DOT_MATCHES_ALL).find(js)?.groupValues?.get(1)
                ?.let { body -> Regex("\"([^\"]+)\"").findAll(body).map { it.groupValues[1] }.toList() }
        val css = list("CSS_FILES") ?: return null
        val mods = list("BUNDLE_MODULE_FILES") ?: return null
        return css to mods
    }

    fun read(relPath: String): ByteArray? {
        val rel = relPath.trimStart('/').substringBefore('?')
        if (rel.isEmpty() || rel.contains("..") || rel.contains('\\')) return null
        synchronized(lock) {
            if (cache.containsKey(rel)) return cache[rel]
            val data = if (uiDir != null) File(uiDir, rel).takeIf { it.isFile }?.readBytes()
            else Frontend::class.java.getResourceAsStream("/web/$rel")?.use { it.readBytes() }
            cache[rel] = data
            return data
        }
    }

    private fun readManifest(): Pair<List<String>, List<String>> {
        liveManifest()?.let { return it }
        val text = Frontend::class.java.getResourceAsStream("/web/bundle-manifest.txt")?.use { String(it.readBytes()) } ?: ""
        val css = ArrayList<String>()
        val js = ArrayList<String>()
        for (line in text.lines()) {
            when {
                line.startsWith("css ") -> css += line.removePrefix("css ").trim()
                line.startsWith("js ") -> js += line.removePrefix("js ").trim()
            }
        }
        return css to js
    }

    private fun build() {
        val started = System.currentTimeMillis()
        val (cssFiles, jsFiles) = manifest
        cssBundle = cssFiles.joinToString("\n") { read(it)?.toString(Charsets.UTF_8) ?: "" }
        jsBundle = jsFiles.joinToString("\n") { read(it)?.toString(Charsets.UTF_8) ?: "" }
            .replace(Regex("</script", RegexOption.IGNORE_CASE), "<\\\\/script")
        buildId = fnv1a(version + "\n" + cssBundle + "\n" + jsBundle)
        builtAt = System.currentTimeMillis()
        buildMs = builtAt - started
    }

    fun flush(): Map<String, Any?> = synchronized(lock) {
        val before = buildId
        val dropped = cache.size
        cache.clear()
        manifest = readManifest()
        build()
        linkedMapOf("ok" to true, "version" to version, "previousBuildId" to before, "buildId" to buildId,
            "changed" to (before != buildId), "filesDropped" to dropped, "buildMs" to buildMs)
    }

    fun info(): Map<String, Any?> = linkedMapOf("version" to version, "buildId" to buildId, "builtAt" to builtAt, "buildMs" to buildMs)

    fun html(bootstrap: Map<String, Any?>): String {
        val safeBootstrap = Json.stringify(bootstrap).replace("<", "\\u003c")
        val build = Json.stringify(mapOf("version" to version, "buildId" to buildId))
        val v = buildId
        return """<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content" />
    <title>MochiBerry BundleIDE (MBBIDE) v$version</title>
    <meta name="mbbide-build" content="$v" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <style>$cssBundle</style>
    <script src="/vendor/vue.global.prod.js?v=$v"></script>
    <script src="/vendor/qrcode.js?v=$v"></script>
    <script src="/vendor/xterm.js?v=$v"></script>
    <script src="/vendor/addon-fit.js?v=$v"></script>
  </head>
  <body>
    <div id="app"></div>
    <script>window.__MBBIDE_BOOTSTRAP__ = $safeBootstrap;window.__MBBIDE_BUILD__ = $build;</script>
    <script>$jsBundle</script>
  </body>
</html>"""
    }

    companion object {
        fun fnv1a(text: String): String {
            var h = 0x811c9dc5.toInt()
            for (ch in text) {
                h = h xor ch.code
                h *= 0x01000193
            }
            return "%08x".format(h)
        }

        val FAVICON = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#ffd1e6" stroke="#3a2440" stroke-width="4"/><text x="32" y="42" font-size="30" text-anchor="middle">🍡</text></svg>"""

        fun mime(path: String): String = when (path.substringAfterLast('.', "").lowercase()) {
            "html" -> "text/html; charset=utf-8"
            "js", "mjs" -> "application/javascript; charset=utf-8"
            "css" -> "text/css; charset=utf-8"
            "json" -> "application/json; charset=utf-8"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "gif" -> "image/gif"
            "webp" -> "image/webp"
            "ico" -> "image/x-icon"
            "woff" -> "font/woff"
            "woff2" -> "font/woff2"
            "mp3" -> "audio/mpeg"
            "wav" -> "audio/wav"
            "ogg" -> "audio/ogg"
            "mp4" -> "video/mp4"
            "webm" -> "video/webm"
            else -> "application/octet-stream"
        }
    }
}
