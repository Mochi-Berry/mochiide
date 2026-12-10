package com.archanaberry.mochiberry.ide.server

import java.io.File
import java.time.Instant

/**
 * Kotlin port of server/services/workspaceService.js (the Node backend): same JSON shapes, so the
 * web workbench works unchanged. Disk-backed folders, file CRUD, rename, projects, folder browser.
 */
class Workspace(val projectsRoot: File) {
    private val skipDirs = setOf(".git", "node_modules", "dist", "build", "build_manual", ".ide", ".rspack", "repos", "__pycache__", "target", ".cache")
    private val mediaExt = setOf("png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "svg", "mp3", "wav", "ogg", "flac", "aac", "m4a", "mp4", "webm", "mov", "mkv")
    private val maxFiles = 400
    private val maxDepth = 8
    private val maxTextBytes = 512 * 1024

    private var projectName = "mochi-workspace"
    private var projectSource = "memory://empty"
    private var setup: MutableMap<String, Any?> = linkedMapOf("execMode" to "JIT Fast", "targetOs" to "UBerryNix", "packages" to listOf("berry:ui", "mochi:fs"))
    private var files: MutableMap<String, MutableMap<String, Any?>> = linkedMapOf()
    private var folders: MutableList<String> = mutableListOf()
    private val history = ArrayList<Map<String, Any?>>()
    private var diskRoot = ""
    private var projectOpen = false
    private val savedProjects = ArrayList<Map<String, Any?>>()

    init {
        projectsRoot.mkdirs()
        snapshot("Initialized workspace service.")
    }

    @Synchronized
    fun state(): Map<String, Any?> = linkedMapOf(
        "projectName" to projectName, "projectSource" to projectSource, "setup" to setup,
        "files" to files, "folders" to folders, "history" to history, "diskWorkspaceRoot" to diskRoot,
        "projectOpen" to projectOpen, "savedProjects" to savedProjects
    )

    private fun norm(v: String): String = v.replace(Regex("\\\\+"), "/").replace(Regex("/+"), "/").trimEnd('/').let {
        if (it.isEmpty() && v.startsWith("/")) "/" else it
    }

    private fun safeName(v: String?): String =
        (v ?: "berry-app").replace(Regex("[^A-Za-z0-9._-]"), "-").trim('-').ifEmpty { "berry-app" }

    private fun meta(rel: String): Map<String, Any?> {
        val base = rel.substringAfterLast('/')
        val ext = if (base.contains('.')) base.substringAfterLast('.').lowercase() else ""
        val isMedia = ext in mediaExt
        val kind = when {
            !isMedia -> null
            ext == "svg" -> "vector"
            ext in setOf("mp3", "wav", "ogg", "flac", "aac", "m4a") -> "audio"
            ext in setOf("mp4", "webm", "mov", "mkv") -> "video"
            else -> "image"
        }
        return mapOf("ext" to ext, "isMedia" to isMedia, "mediaKind" to kind,
            "lang" to (if (ext.isNotEmpty()) ext.uppercase() else "TEXT"),
            "badge" to (if (ext.isNotEmpty()) ext.take(4).uppercase() else "FILE"))
    }

    private fun snapshot(description: String) {
        val nextId = ((history.firstOrNull()?.get("id") as? Int) ?: 0) + 1
        history.add(0, linkedMapOf("id" to nextId, "title" to "Snapshot #$nextId — Just now", "description" to description, "createdAt" to Instant.now().toString()))
        while (history.size > 20) history.removeAt(history.size - 1)
    }

    private fun scan(root: File): Int {
        val fs = linkedMapOf<String, MutableMap<String, Any?>>()
        val dirs = mutableListOf<String>()
        var count = 0
        fun walk(dir: File, prefix: String, depth: Int) {
            if (depth > maxDepth || count >= maxFiles) return
            val entries = dir.listFiles()?.sortedBy { it.name } ?: return
            for (e in entries) {
                if (count >= maxFiles) break
                val rel = if (prefix.isEmpty()) e.name else "$prefix/${e.name}"
                if (e.isDirectory) {
                    if (e.name.lowercase() in skipDirs) continue
                    dirs += rel
                    walk(e, rel, depth + 1)
                    continue
                }
                if (!e.isFile) continue
                val m = meta(rel)
                val size = e.length()
                val entry: MutableMap<String, Any?> = linkedMapOf("path" to rel, "lang" to m["lang"], "badge" to m["badge"])
                when {
                    m["isMedia"] == true -> {
                        entry["mediaKind"] = m["mediaKind"]; entry["sizeBytes"] = size
                        entry["diskPath"] = norm(e.absolutePath); entry["diskMedia"] = true; entry["content"] = ""
                    }
                    size > maxTextBytes -> {
                        entry["sizeBytes"] = size; entry["diskPath"] = norm(e.absolutePath)
                        entry["content"] = "// Large file ($size bytes): $rel\n"
                    }
                    else -> {
                        entry["diskPath"] = norm(e.absolutePath)
                        entry["content"] = runCatching { e.readText() }.getOrElse { "// Binary or unreadable file ($size bytes): $rel\n" }
                    }
                }
                fs[rel] = entry
                count++
            }
        }
        walk(root, "", 0)
        files = fs
        folders = dirs
        return count
    }

    private fun addSaved(path: String, name: String, kit: String) {
        savedProjects.removeAll { it["diskPath"] == path || it["name"] == name }
        savedProjects.add(0, linkedMapOf("name" to name, "starterKit" to kit, "source" to path, "diskPath" to path, "lastOpenedAt" to Instant.now().toString()))
        while (savedProjects.size > 20) savedProjects.removeAt(savedProjects.size - 1)
    }

    private fun openInternal(path: String, kit: String = "Local Folder", silent: Boolean = false): Map<String, Any?> {
        val clean = norm(path)
        val dir = File(clean)
        require(clean.isNotEmpty() && !clean.split('/').contains("..") && dir.isDirectory) { "Folder not found on disk: ${clean.ifEmpty { "(empty path)" }}" }
        val count = scan(dir)
        projectName = clean.split('/').lastOrNull { it.isNotEmpty() } ?: "workspace"
        projectSource = clean
        diskRoot = clean
        projectOpen = true
        addSaved(clean, projectName, kit)
        if (!silent) snapshot("Opened folder \"$clean\" ($count file(s)).")
        return state()
    }

    @Synchronized fun openFolder(path: String) = openInternal(path)

    @Synchronized
    fun updateFile(key: String, content: String): Map<String, Any?>? {
        val f = files[key] ?: return null
        f["content"] = content
        (f["diskPath"] as? String)?.let { p -> runCatching { File(p).writeText(content) }.getOrElse { return null } }
        return f
    }

    private fun relOk(raw: String?): String? {
        val rel = norm(raw ?: "").trimStart('/')
        return if (rel.isEmpty() || rel.split('/').contains("..")) null else rel
    }

    @Synchronized
    fun createFile(raw: String?): Map<String, Any?>? {
        val rel = relOk(raw) ?: return null
        if (diskRoot.isNotEmpty()) {
            val f = File(diskRoot, rel)
            f.parentFile?.mkdirs()
            if (!f.exists()) f.writeText("// New file: $rel\n")
            openInternal(diskRoot, silent = true)
            snapshot("Created file $rel.")
            return mapOf("key" to rel, "file" to files[rel])
        }
        val m = meta(rel)
        val f: MutableMap<String, Any?> = linkedMapOf("path" to rel, "lang" to m["lang"], "badge" to m["badge"], "content" to "// New file: $rel\n")
        files[rel] = f
        snapshot("Created file $rel.")
        return mapOf("key" to rel, "file" to f)
    }

    @Synchronized
    fun createFolder(raw: String?): Map<String, Any?>? {
        val rel = relOk(raw) ?: return null
        if (diskRoot.isNotEmpty()) {
            File(diskRoot, rel).mkdirs()
            openInternal(diskRoot, silent = true)
        } else if (rel !in folders) {
            folders.add(rel); folders.sort()
        }
        snapshot("Created folder $rel.")
        return mapOf("ok" to true, "path" to rel)
    }

    @Synchronized
    fun rename(key: String, newPath: String): Map<String, Any?>? {
        val rel = relOk(newPath) ?: return null
        if (diskRoot.isEmpty()) return null
        val old = (files[key]?.get("diskPath") as? String)?.let(::File) ?: File(diskRoot, key)
        if (!old.exists()) return null
        val target = File(diskRoot, rel)
        target.parentFile?.mkdirs()
        if (!old.renameTo(target)) return null
        openInternal(diskRoot, silent = true)
        snapshot("Renamed $key → $rel.")
        return mapOf("ok" to true, "key" to rel)
    }

    @Synchronized
    fun delete(key: String): Boolean {
        val file = files[key]
        val isFolder = key in folders
        if (file == null && !isFolder) return false
        if (diskRoot.isNotEmpty()) {
            val target = (file?.get("diskPath") as? String)?.let(::File) ?: File(diskRoot, key)
            if (!target.exists()) return false
            if (target.isDirectory) target.deleteRecursively() else target.delete()
            openInternal(diskRoot, silent = true)
        } else if (file != null) files.remove(key)
        else folders.removeAll { it == key || it.startsWith("$key/") }
        snapshot("Removed $key.")
        return true
    }

    @Synchronized
    fun applySetup(input: Map<String, Any?>): Map<String, Any?> {
        setup = linkedMapOf(
            "execMode" to (input.str("execMode") ?: "JIT Fast"),
            "targetOs" to (input.str("targetOs") ?: "UBerryNix"),
            "packages" to ((input["packages"] as? List<*>)?.map { it.toString() } ?: emptyList<String>())
        )
        snapshot("Updated Mochi Setup (${setup["execMode"]} · ${setup["targetOs"]}).")
        return state()
    }

    @Synchronized
    fun createProject(input: Map<String, Any?>): Map<String, Any?> {
        val base = safeName(input.str("projectName")?.trim()?.ifEmpty { null } ?: "berry-pastel-app")
        var name = base
        var n = 2
        while (File(projectsRoot, name).exists()) name = "$base-${n++}"
        val root = File(projectsRoot, name)
        root.mkdirs()
        val kit = input.str("starterKit") ?: "Zero Template (Empty)"
        if (kit != "Zero Template (Empty)") {
            File(root, "src").mkdirs()
            File(root, "src/main.js").writeText("// Runnable directly on MochiBerry (mbjs.exe --std)\nconsole.log(\"Hello from Mochi IDE!\");\nconsole.log(\"Project:\", \"$name\");\n")
            File(root, "berry.json").writeText(Json.stringify(linkedMapOf("name" to name, "entry" to "src/main.js", "mode" to setup["execMode"], "target" to setup["targetOs"], "packages" to setup["packages"])))
        }
        if (input["initGit"] == true) {
            runCatching { ProcessBuilder("git", "-C", root.absolutePath, "init", "-b", "main").redirectErrorStream(true).start().waitFor() }
        }
        openInternal(root.absolutePath, kit = kit, silent = true)
        snapshot("Created project \"$name\" ($kit).")
        return state()
    }

    @Synchronized
    fun loadProject(input: Map<String, Any?>): Map<String, Any?>? {
        val wanted = input.str("projectName")
        val saved = savedProjects.firstOrNull { it["name"] == wanted } ?: savedProjects.firstOrNull()
        (saved?.get("diskPath") as? String)?.let { p -> if (File(p).isDirectory) return openInternal(p, kit = saved["starterKit"]?.toString() ?: "Local Folder", silent = true) }
        val candidate = File(projectsRoot, safeName(wanted))
        return if (candidate.isDirectory) openInternal(candidate.absolutePath, silent = true) else null
    }

    @Synchronized
    fun closeProject(): Map<String, Any?> {
        projectOpen = false
        snapshot("Returned to launcher from \"$projectName\".")
        return state()
    }

    fun listDirectories(raw: String?): Map<String, Any?> {
        val clean = norm(raw?.ifEmpty { null } ?: projectsRoot.absolutePath)
        val dir = File(if (Regex("^[A-Za-z]:$").matches(clean)) "$clean/" else clean)
        if (clean.isEmpty() || !dir.isDirectory) return mapOf("ok" to false, "path" to clean, "parent" to "", "dirs" to emptyList<Any>(), "hasGit" to false)
        var hasGit = false
        val dirs = ArrayList<Map<String, Any?>>()
        for (e in dir.listFiles().orEmpty()) {
            if (e.name == ".git") { hasGit = true; continue }
            if (!e.isDirectory) continue
            dirs += linkedMapOf("name" to e.name, "path" to norm(e.absolutePath), "hasGit" to File(e, ".git").exists(), "hasProject" to File(e, "berry.json").exists())
        }
        dirs.sortBy { it["name"] as String }
        val slash = clean.lastIndexOf('/')
        val parent = if (slash > 0 && !Regex("^[A-Za-z]:$").matches(clean)) clean.substring(0, slash) else ""
        return linkedMapOf("ok" to true, "path" to clean, "parent" to parent, "dirs" to dirs, "hasGit" to hasGit)
    }

    fun readDiskFile(raw: String?): Map<String, Any?>? {
        val clean = norm(raw ?: "")
        val f = File(clean)
        if (clean.isEmpty() || !f.isFile) return null
        if (diskRoot.isNotEmpty() && !clean.startsWith(diskRoot)) return null
        if (f.length() > maxTextBytes) return null
        val m = meta(clean)
        return linkedMapOf("ok" to true, "path" to clean, "lang" to m["lang"], "badge" to m["badge"], "mediaKind" to m["mediaKind"],
            "sizeBytes" to f.length(), "content" to if (m["isMedia"] == true) "" else f.readText())
    }
}
