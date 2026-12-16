package com.archanaberry.mochiberry.ide.android

import android.content.Context
import android.system.Os
import com.archanaberry.mochiberry.ide.AlpineRelease
import com.archanaberry.mochiberry.ide.CpuArch
import com.archanaberry.mochiberry.ide.MochiIde
import com.archanaberry.mochiberry.ide.Proot
import com.archanaberry.mochiberry.ide.ProotLayout
import com.archanaberry.mochiberry.ide.TarGz
import java.io.File
import java.io.IOException
import java.nio.file.FileVisitResult
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.nio.file.SimpleFileVisitor
import java.nio.file.attribute.BasicFileAttributes
import java.util.zip.ZipInputStream

/**
 * Owns the on-device Alpine userland. Everything ships INSIDE the APK as "native libraries"
 * (Android only allows exec from nativeLibraryDir, and those files are extracted at install time):
 *   libproot.so / libproot-loader.so / libtalloc.so   proot (Termux build)
 *   libmochirootfs.so                                 Alpine rootfs tar.gz with MochiBerry built in
 *                                                     (/usr/bin/mbjs, mbjsc, cmochi, libmbjs.so, and
 *                                                     /usr/bin/node = MochiBerry's Node layer in
 *                                                     /usr/lib/mochiberry). There is no Node.js.
 * 100% offline: first launch unpacks the rootfs, nothing is ever downloaded. Layout:
 *   files/alpine          rootfs            files/projects -> /root/projects
 *   files/lib             libtalloc.so.2    rootfs/opt/mochi-ide  the IDE (web UI + mbjs backend)
 */
class AlpineHost(private val context: Context, private val log: (String) -> Unit) {
    data class Progress(val stage: String, val fraction: Float = -1f)

    private val files = context.filesDir
    val rootfs = File(files, "alpine")
    private val libDir = File(files, "lib")
    /** Shared storage (/storage/emulated/0), readable once "All files access" is granted. */
    private val sdcard: File? = Permissions.sharedStorageRoot().takeIf { Permissions.hasAllFilesAccess(context) }
    /**
     * Projects live on shared storage when allowed: /sdcard/mochiide (the IDE's own state in
     * /sdcard/mochiide/.ide), seen inside Alpine as /mnt/sdcard/mochiide and /root/projects.
     * Without the permission they stay in app storage (files/projects).
     */
    private val projects: File = sdcard?.let { File(it, "mochiide") } ?: File(files, "projects")
    /**
     * Project sandbox (ide/src/server/projectSandbox.js). Both project stores are bound under a
     * hidden path only the IDE server knows (stable, so saved project paths keep working):
     *   <vault>/internal  files/projects (app storage: full Linux, ELF programs run)
     *   <vault>/sdcard    /sdcard/mochiide (file managers see it; shared storage cannot run ELF)
     * and /sdcard/mochiide is covered by an empty folder for everything else in the guest. The
     * open project is /home/<project>; other projects are out of a terminal's reach. Android's
     * DocumentsUI still shows every project (MochiDocumentsProvider, shared storage).
     */
    private val internalProjects = File(files, "projects")
    private val vault: String = run {
        val id = File(files, "vault.id")
        val existing = runCatching { id.readText().trim() }.getOrNull()
        if (existing != null && existing.matches(Regex("[0-9a-f]{24}"))) "/.mochi-$existing" else {
            val bytes = ByteArray(12).also { java.security.SecureRandom().nextBytes(it) }
            val hex = bytes.joinToString("") { "%02x".format(it) }
            runCatching { id.writeText(hex) }
            "/.mochi-$hex"
        }
    }
    private val maskDir = File(files, "mask-empty")
    val projectsInGuest: String = if (sdcard != null) "$vault/sdcard" else "$vault/internal"
    private val internalInGuest = "$vault/internal"
    /** where projects were before the vault (saved project paths are moved over by the server) */
    private val legacyRoots: String = buildList {
        if (sdcard != null) {
            add("/mnt/sdcard/mochiide=$vault/sdcard")
            add("/sdcard/mochiide=$vault/sdcard")
            add("${sdcard.absolutePath}/mochiide=$vault/sdcard")
        }
        add("/root/projects=$projectsInGuest")
    }.joinToString(";")
    private val tmp = File(context.cacheDir, "proot-tmp")
    private val nativeDir = File(context.applicationInfo.nativeLibraryDir)
    private val embeddedRootfs = File(nativeDir, "libmochirootfs.so")
    private val rootfsStamp = File(files, "alpine.stamp")

    private val packageInfo = context.packageManager.getPackageInfo(context.packageName, 0)
    /** e.g. "0.0.4_alpha-ci57 (57)": tells one CI build of the APK from another. */
    @Suppress("DEPRECATION")
    val buildLabel: String = "${packageInfo.versionName} (${packageInfo.versionCode})"
    private val apkUpdateTime: Long = packageInfo.lastUpdateTime

    /**
     * Deletes a tree WITHOUT following symbolic links. Kotlin's File.deleteRecursively() enters
     * symlinked directories, and a guest link such as /root/projects -> /mnt/sdcard/mochiide
     * resolves on the host to real shared storage: deleting the old rootfs must never reach it.
     */
    private fun deleteTree(target: File) {
        val path = target.toPath()
        if (!Files.exists(path, LinkOption.NOFOLLOW_LINKS)) return
        if (Files.isSymbolicLink(path) || !Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS)) {
            Files.deleteIfExists(path)
            return
        }
        Files.walkFileTree(path, object : SimpleFileVisitor<Path>() { // no FOLLOW_LINKS option
            override fun visitFile(file: Path, attrs: BasicFileAttributes): FileVisitResult {
                Files.deleteIfExists(file) // regular files and symlinks (the link, not its target)
                return FileVisitResult.CONTINUE
            }

            override fun visitFileFailed(file: Path, exc: IOException): FileVisitResult {
                runCatching { Files.deleteIfExists(file) }
                return FileVisitResult.CONTINUE
            }

            override fun postVisitDirectory(dir: Path, exc: IOException?): FileVisitResult {
                runCatching { Files.deleteIfExists(dir) }
                return FileVisitResult.CONTINUE
            }
        })
    }

    /** Moves the user's data from an old tree into its replacement (same file system: a rename). */
    private fun carryOver(from: File, to: File, paths: List<String>): List<String> {
        val moved = mutableListOf<String>()
        for (p in paths) {
            val old = File(from, p)
            if (!Files.exists(old.toPath(), LinkOption.NOFOLLOW_LINKS)) continue
            val fresh = File(to, p)
            deleteTree(fresh)
            fresh.parentFile?.mkdirs()
            if (old.renameTo(fresh)) moved += p else log("could not keep /$p across the update")
        }
        return moved
    }

    /**
     * After an APK update: everything the user added to the old Linux image (packages from apk add,
     * such as coreutils, files in /usr/local, /etc changes that the new image does not have) moves
     * into the new image. A file the new image ships wins; /opt/mochi-ide is reinstalled from the
     * APK (its data is carried over separately).
     */
    private fun mergeUserExtras(old: File, fresh: File, rel: String = ""): Int {
        var moved = 0
        val names = old.list() ?: return 0
        for (name in names) {
            val path = if (rel.isEmpty()) name else "$rel/$name"
            if (path in MERGE_SKIP) continue
            val o = File(old, name)
            val n = File(fresh, name)
            val nPath = n.toPath()
            if (!Files.exists(nPath, LinkOption.NOFOLLOW_LINKS)) {
                if (o.renameTo(n)) moved++
            } else if (Files.isDirectory(o.toPath(), LinkOption.NOFOLLOW_LINKS) && Files.isDirectory(nPath, LinkOption.NOFOLLOW_LINKS) &&
                !Files.isSymbolicLink(o.toPath()) && !Files.isSymbolicLink(nPath)) {
                moved += mergeUserExtras(o, n, path)
            } else if (!Files.isSymbolicLink(o.toPath()) && Files.isSymbolicLink(nPath) &&
                Files.isRegularFile(o.toPath(), LinkOption.NOFOLLOW_LINKS)) {
                // The fresh image ships a busybox applet symlink, the old one has a real binary:
                // a package installed by the user (coreutils, grep, ...) replaced that symlink,
                // and must not disappear on an APK update.
                n.delete()
                if (o.renameTo(n)) moved++
            }
        }
        return moved
    }

    /** apk's database: the packages the user installed stay known (apk info, apk upgrade, apk del) */
    private fun mergeApkDatabase(old: File, fresh: File) {
        runCatching {
            val oldDb = File(old, "lib/apk/db/installed")
            val newDb = File(fresh, "lib/apk/db/installed")
            if (oldDb.isFile && newDb.isFile) {
                val blocks = { t: String -> t.split(Regex("""\n\s*\n""")).map { it.trim() }.filter { it.isNotEmpty() } }
                val nameOf = { b: String -> b.lineSequence().firstOrNull { it.startsWith("P:") }?.substring(2) ?: "" }
                val fresher = blocks(newDb.readText())
                val have = fresher.map(nameOf).toSet()
                val extra = blocks(oldDb.readText()).filter { nameOf(it).isNotEmpty() && nameOf(it) !in have }
                if (extra.isNotEmpty()) newDb.writeText((fresher + extra).joinToString("\n\n") + "\n\n")
            }
            val oldWorld = File(old, "etc/apk/world")
            val newWorld = File(fresh, "etc/apk/world")
            if (oldWorld.isFile) {
                val all = (if (newWorld.isFile) newWorld.readLines() else emptyList()) + oldWorld.readLines()
                newWorld.parentFile?.mkdirs()
                newWorld.writeText(all.map { it.trim() }.filter { it.isNotEmpty() }.distinct().joinToString("\n") + "\n")
            }
        }.onFailure { log("apk database merge: ${it.message}") }
    }

    private fun unpackEmbeddedRootfs(stamp: String, progress: (Progress) -> Unit) {
        progress(Progress(Lang.t("android.stage_unpacking", "Unpacking Linux"), 0f))
        val staging = File(files, "alpine.partial")
        deleteTree(staging)
        staging.mkdirs()
        val total = embeddedRootfs.length().toFloat()
        embeddedRootfs.inputStream().use { input ->
            TarGz.extract(input, staging) { done -> progress(Progress(Lang.t("android.stage_unpacking", "Unpacking Linux"), (done / total).coerceIn(0f, 1f))) }
        }
        // An APK update brings a new image, but what the user made inside the old one stays:
        // installed extensions, themes, logs, MCP token (.ide), cloned repos and the home folder.
        if (rootfs.isDirectory) {
            val kept = carryOver(rootfs, staging, USER_DATA_IN_ROOTFS)
            if (kept.isNotEmpty()) log("Kept across the update: " + kept.joinToString { "/$it" })
            mergeApkDatabase(rootfs, staging)
            val extras = mergeUserExtras(rootfs, staging)
            if (extras > 0) log("Kept $extras file(s) / folder(s) the user added to Linux (packages, /usr/local, ...)")
        }
        deleteTree(rootfs)
        if (!staging.renameTo(rootfs)) throw IOException("Could not move the rootfs into place")
        rootfsStamp.writeText(stamp)
        log("Alpine rootfs unpacked from the APK ($buildLabel, ${embeddedRootfs.length()} bytes)")
    }

    val layout: ProotLayout
        get() = ProotLayout(
            prootBinary = File(nativeDir, "libproot.so").absolutePath,
            loader = File(nativeDir, "libproot-loader.so").takeIf { it.exists() }?.absolutePath,
            rootfs = rootfs.absolutePath,
            tmpDir = tmp.absolutePath,
            libDir = libDir.absolutePath,
            binds = buildList {
                add(internalProjects.absolutePath to "$vault/internal")
                sdcard?.let { sd ->
                    // the whole shared storage, under every path Android apps and scripts expect
                    add("/storage" to "/storage")
                    add(sd.absolutePath to "/sdcard")
                    add(sd.absolutePath to "/mnt/sdcard")
                    // the /sdcard project store: only through the vault; its public paths are empty
                    add(projects.absolutePath to "$vault/sdcard")
                    add(maskDir.absolutePath to "/sdcard/mochiide")
                    add(maskDir.absolutePath to "/mnt/sdcard/mochiide")
                    add(maskDir.absolutePath to "${sd.absolutePath}/mochiide")
                    add(maskDir.absolutePath to "/storage/self/primary/mochiide")
                }
            }
        )

    fun prepare(arch: CpuArch, progress: (Progress) -> Unit) {
        if (!File(nativeDir, "libproot.so").exists()) {
            throw IOException(Lang.t("android.err_no_proot", "proot is missing from this APK (jniLibs). Build it with the CI workflow."))
        }
        tmp.mkdirs(); projects.mkdirs(); internalProjects.mkdirs(); maskDir.mkdirs(); libDir.mkdirs()
        linkProotLibs()

        // 100% offline: the Linux image (Alpine + MochiBerry, no Node.js) ships inside the APK.
        // Nothing is downloaded, on first launch or ever.
        if (!embeddedRootfs.isFile) {
            throw IOException(Lang.t("android.err_no_rootfs", "This APK ({build}) has no embedded Linux image (libmochirootfs.so); install an APK built by the CI workflow.", "build" to buildLabel))
        }
        // Re-extract when the APK changed. Native libraries keep a fixed 1981 mtime inside the APK
        // and the version name rarely changes, so the stamp uses the install's update time too.
        val stamp = "${embeddedRootfs.length()}:$apkUpdateTime:$buildLabel"
        var unpacked = false
        if (!rootfs.isDirectory || !rootfsStamp.exists() || rootfsStamp.readText() != stamp) {
            unpackEmbeddedRootfs(stamp, progress)
            unpacked = true
        }
        val mbjs = File(rootfs, AlpineRelease.MBJS_IN_ROOTFS)
        if (!mbjs.exists() && !unpacked) {
            // a rootfs left over from an older APK: unpack this APK's image once more
            log("mbjs missing from the unpacked rootfs; unpacking the APK's image again")
            unpackEmbeddedRootfs(stamp, progress)
        }
        if (!mbjs.exists()) {
            throw IOException(
                "MochiBerry (mbjs) is missing from this APK's Linux image, so the IDE server cannot start. " +
                    "This APK ($buildLabel, image ${embeddedRootfs.length()} bytes) was built without MochiBerry: " +
                    "install an APK whose CI run passed the \"MochiBerry linux-aarch64-musl\" job."
            )
        }
        log("MochiBerry: /${AlpineRelease.MBJS_IN_ROOTFS}" + (if (File(rootfs, "usr/bin/node").exists()) ", node = MochiBerry node layer" else ""))
        progress(Progress(Lang.t("android.stage_installing", "Installing Mochi IDE")))
        installIdeBundle()
    }

    /**
     * proot's shared libraries (libtalloc.so.2, libandroid-shmem.so, ...) are shipped as flat
     * lib*.so files in nativeLibraryDir; assets/proot-libs.txt maps each one to its SONAME,
     * which is symlinked into files/lib (proot runs with LD_LIBRARY_PATH=files/lib).
     */
    private fun linkProotLibs() {
        val pairs = runCatching {
            context.assets.open("proot-libs.txt").bufferedReader().readLines()
                .mapNotNull { line -> line.trim().split(Regex("\\s+")).takeIf { it.size == 2 }?.let { it[0] to it[1] } }
        }.getOrDefault(emptyList()).ifEmpty { listOf("libtalloc.so" to "libtalloc.so.2") }
        for ((file, soname) in pairs) {
            val target = File(nativeDir, file)
            if (!target.exists()) { log("missing native library $file"); continue }
            val link = File(libDir, soname)
            if (link.exists() || runCatching { Os.readlink(link.absolutePath) }.isSuccess) link.delete()
            Os.symlink(target.absolutePath, link.absolutePath) // nativeLibraryDir changes on app updates
        }
    }

    /** Unpacks assets/mochi-ide.zip into /opt/mochi-ide when missing or from an older version. */
    private fun installIdeBundle() {
        val dest = File(rootfs, "opt/mochi-ide")
        val marker = File(dest, ".mochi-version")
        if (marker.exists() && marker.readText() == MochiIde.version) return
        // keep the IDE's own data while its program files are replaced
        val parked = File(files, "mochi-ide.keep")
        deleteTree(parked)
        parked.mkdirs()
        carryOver(dest, parked, IDE_DATA)
        deleteTree(dest)
        dest.mkdirs()
        val root = dest.canonicalFile
        context.assets.open("mochi-ide.zip").use { raw ->
            ZipInputStream(raw).use { zip ->
                while (true) {
                    val e = zip.nextEntry ?: break
                    val out = File(dest, e.name)
                    if (!out.canonicalPath.startsWith(root.path + File.separator)) throw IOException("Blocked entry ${e.name}")
                    if (e.isDirectory) out.mkdirs() else {
                        out.parentFile?.mkdirs()
                        out.outputStream().use { zip.copyTo(it) }
                    }
                }
            }
        }
        val restored = carryOver(parked, dest, IDE_DATA)
        if (restored.isNotEmpty()) log("Kept the IDE data: " + restored.joinToString())
        deleteTree(parked)
        marker.writeText(MochiIde.version)
    }

    private companion object {
        /** IDE data inside /opt/mochi-ide that program updates must not erase. */
        val IDE_DATA = listOf(".ide", "repos", ".mbbide-workspace.json")

        /** not merged from an old image: the IDE program (reinstalled from the APK) and kernel files */
        val MERGE_SKIP = setOf("opt/mochi-ide", "proc", "sys", "dev", "tmp", "lib/apk/db/installed", "etc/apk/world")

        /** Paths of the Linux image that belong to the user (relative to the rootfs). */
        val USER_DATA_IN_ROOTFS = IDE_DATA.map { "opt/mochi-ide/$it" } + "root"
    }

    fun runInAlpine(command: List<String>): Int {
        val p = start(command)
        p.inputStream.bufferedReader().forEachLine { log(it) }
        return p.waitFor()
    }

    fun start(command: List<String>, workdir: String? = null): Process {
        val pb = ProcessBuilder(Proot.argv(layout, command, workdir))
        pb.environment().putAll(Proot.env(layout))
        pb.redirectErrorStream(true)
        return pb.start()
    }

    /** The mbjs backend (src/server.js) + full web UI, served on 127.0.0.1 inside the device. */
    fun startIdeServer(port: Int = MochiIde.ANDROID_PORT): Process = start(
        listOf(
            "/bin/sh", "-c",
            "export MBBIDE_HOST=127.0.0.1 MBBIDE_PORT=$port MBBIDE_PROJECTS_ROOT=$projectsInGuest " +
                "MBBIDE_SANDBOX=1 MBBIDE_INTERNAL_ROOT=$internalInGuest MBBIDE_LEGACY_ROOTS='$legacyRoots' " +
                "MBBIDE_WORKSPACE_ROOT=/opt MBJS_BIN=/usr/bin/mbjs TMPDIR=/tmp MBJS_NO_EXIT_ON_REJECTION=1; " +
                // terminal + Node layer natives come with MochiBerry in the rootfs (install-node-layer.sh)
                "[ -f /usr/lib/mochiberry/mochiproc.so ] && export MOCHIPROC_PATH=/usr/lib/mochiberry/mochiproc.so; " +
                "[ -x /usr/bin/node ] && export MOCHI_NODE_BIN=/usr/bin/node; " +
                "cd /opt/mochi-ide && exec /usr/bin/mbjs -m src/server.js"
        ),
        workdir = "/opt/mochi-ide"
    )
}
