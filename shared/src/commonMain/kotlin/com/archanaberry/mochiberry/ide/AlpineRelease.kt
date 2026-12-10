package com.archanaberry.mochiberry.ide

/**
 * Alpine minirootfs release discovery.
 *
 * Alpine publishes `latest-releases.yaml` per architecture, e.g.
 *   https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/aarch64/latest-releases.yaml
 * with one entry per flavor. We pick `flavor: alpine-minirootfs` and use its file name and
 * sha256, so the download is always verified and never pinned to a stale version.
 */
data class AlpineArtifact(
    val branch: String,
    val arch: String,
    val version: String,
    val file: String,
    val sha256: String,
    val size: Long
) {
    fun url(mirror: String = AlpineRelease.DEFAULT_MIRROR): String =
        "${mirror.trimEnd('/')}/$branch/releases/$arch/$file"
}

object AlpineRelease {
    const val DEFAULT_MIRROR = "https://dl-cdn.alpinelinux.org/alpine"
    const val DEFAULT_BRANCH = "latest-stable"
    const val MINIROOTFS_FLAVOR = "alpine-minirootfs"

    fun indexUrl(arch: CpuArch, branch: String = DEFAULT_BRANCH, mirror: String = DEFAULT_MIRROR): String {
        require(arch != CpuArch.UNKNOWN) { "Unsupported architecture" }
        return "${mirror.trimEnd('/')}/$branch/releases/${arch.alpine}/latest-releases.yaml"
    }

    /**
     * Minimal parser for latest-releases.yaml (a YAML list of flat maps). Only the keys we need
     * are read; unknown keys and comments are ignored. Returns null when no minirootfs entry exists.
     */
    fun parseMinirootfs(yaml: String, branch: String = DEFAULT_BRANCH): AlpineArtifact? {
        val entries = mutableListOf<MutableMap<String, String>>()
        var current: MutableMap<String, String>? = null
        // Alpine's real file starts each entry with a bare "-" line and has block scalars
        // ("desc: |" followed by more-indented text lines that may contain colons).
        var blockIndent = -1
        for (rawLine in yaml.lineSequence()) {
            val indent = rawLine.length - rawLine.trimStart().length
            if (blockIndent >= 0) {
                if (rawLine.isBlank() || indent > blockIndent) continue
                blockIndent = -1
            }
            val line = rawLine.substringBefore(" #").trimEnd()
            if (line.isBlank() || line.trimStart().startsWith("#") || line.trim() == "---") continue
            val trimmed = line.trimStart()
            var keyIndent = indent
            val body = when {
                trimmed == "-" -> {
                    current = mutableMapOf<String, String>().also { entries += it }
                    continue
                }
                trimmed.startsWith("- ") -> {
                    current = mutableMapOf<String, String>().also { entries += it }
                    keyIndent = indent + 2
                    trimmed.removePrefix("- ")
                }
                else -> trimmed
            }
            val colon = body.indexOf(':')
            if (colon <= 0 || current == null) continue
            val key = body.substring(0, colon).trim()
            val value = body.substring(colon + 1).trim()
            if (value == "|" || value == ">" || value == "|-" || value == ">-") {
                blockIndent = keyIndent
                continue
            }
            current[key] = value.trim('"', '\'')
        }
        val e = entries.firstOrNull { it["flavor"] == MINIROOTFS_FLAVOR } ?: return null
        val file = e["file"] ?: return null
        val sha = e["sha256"]?.lowercase() ?: return null
        if (!Regex("^[0-9a-f]{64}$").matches(sha)) return null
        if (!file.endsWith(".tar.gz") || file.contains('/') || file.contains("..")) return null
        return AlpineArtifact(
            branch = e["branch"]?.let { if (branch == DEFAULT_BRANCH) branch else it } ?: branch,
            arch = e["arch"] ?: "",
            version = e["version"] ?: "",
            file = file,
            sha256 = sha,
            size = e["size"]?.toLongOrNull() ?: -1L
        )
    }

    /** User tools for a plain minirootfs; the CI rootfs already has them baked in. */
    val EXTRA_PACKAGES = listOf("bash", "git", "curl", "ca-certificates")

    /** Where MochiBerry lives inside the rootfs; its presence means the IDE can start. */
    const val MBJS_IN_ROOTFS = "usr/bin/mbjs"

    /**
     * Optional extras for a plain minirootfs (DNS, repositories, shell comfort). The IDE itself needs
     * none of it: MochiBerry is part of the embedded rootfs, and there is no Node.js to install.
     */
    fun firstBootScript(): String = buildString {
        appendLine("set -e")
        appendLine("[ -s /etc/resolv.conf ] || printf 'nameserver 1.1.1.1\\nnameserver 8.8.8.8\\n' > /etc/resolv.conf")
        appendLine("apk update")
        // the terminal PTY is MochiBerry's own (mochiproc, forkpty); these are user tools only
        appendLine("apk add --no-cache ${EXTRA_PACKAGES.joinToString(" ")}")
        // projects on shared storage belong to the media uid: without this git refuses them
        // ("detected dubious ownership"). The rootfs is private to the app.
        appendLine("git config --system --get-all safe.directory | grep -qx '*' || git config --system --add safe.directory '*'")
    }
}
