package id.mochiberry.ide.android

import android.content.Context
import android.system.Os
import id.mochiberry.ide.AlpineInstaller
import id.mochiberry.ide.AlpineRelease
import id.mochiberry.ide.CpuArch
import id.mochiberry.ide.MochiIde
import id.mochiberry.ide.Proot
import id.mochiberry.ide.ProotLayout
import java.io.File
import java.io.IOException
import java.util.zip.ZipInputStream

/**
 * Owns the on-device Alpine userland:
 *   files/alpine         rootfs (minirootfs ~3 MB download, ~10 MB on disk)
 *   files/lib            libtalloc.so.2 -> nativeLibraryDir/libtalloc.so (proot dependency)
 *   files/projects       user projects, bound to /root/projects inside Alpine
 *   rootfs/opt/mochi-ide the IDE (web UI + Node backend), refreshed when the app version changes
 */
class AlpineHost(private val context: Context, private val log: (String) -> Unit) {
    private val files = context.filesDir
    val rootfs = File(files, "alpine")
    private val libDir = File(files, "lib")
    private val projects = File(files, "projects")
    private val tmp = File(context.cacheDir, "proot-tmp")
    private val nativeDir = File(context.applicationInfo.nativeLibraryDir)

    val layout: ProotLayout
        get() = ProotLayout(
            prootBinary = File(nativeDir, "libproot.so").absolutePath,
            loader = File(nativeDir, "libproot-loader.so").takeIf { it.exists() }?.absolutePath,
            rootfs = rootfs.absolutePath,
            tmpDir = tmp.absolutePath,
            libDir = libDir.absolutePath,
            binds = listOf(projects.absolutePath to "/root/projects")
        )

    fun prepare(arch: CpuArch) {
        if (!File(nativeDir, "libproot.so").exists()) {
            throw IOException("proot is missing from this build (jniLibs). Build the APK with the CI workflow.")
        }
        tmp.mkdirs(); projects.mkdirs(); libDir.mkdirs()
        linkTalloc()
        AlpineInstaller(rootfs, File(context.cacheDir, "alpine-dl"), log = log).install(arch) { done, total ->
            if (total > 0) log("Downloading Alpine… ${done * 100 / total}%")
        }
        if (!File(rootfs, "etc/mochi-ide-ready").exists()) {
            log("First boot: installing nodejs, git and a PTY helper with apk (needs internet)…")
            val code = runInAlpine(listOf("/bin/sh", "-c", AlpineRelease.firstBootScript(withNode = true)))
            if (code != 0) throw IOException("Alpine first-boot setup failed (exit $code)")
        }
        installIdeBundle()
    }

    private fun linkTalloc() {
        val target = File(nativeDir, "libtalloc.so")
        val link = File(libDir, "libtalloc.so.2")
        if (target.exists() && !link.exists()) Os.symlink(target.absolutePath, link.absolutePath)
    }

    /** Unpacks assets/mochi-ide.zip into /opt/mochi-ide when missing or from an older version. */
    private fun installIdeBundle() {
        val dest = File(rootfs, "opt/mochi-ide")
        val marker = File(dest, ".mochi-version")
        if (marker.exists() && marker.readText() == MochiIde.version) return
        log("Installing Mochi IDE ${MochiIde.version} into Alpine…")
        dest.deleteRecursively()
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
        marker.writeText(MochiIde.version)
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

    /** The Node backend + full web UI, served on 127.0.0.1 inside the device. */
    fun startIdeServer(port: Int = MochiIde.NODE_PORT): Process = start(
        listOf(
            "/bin/sh", "-c",
            "export MBBIDE_UI=public HOST=127.0.0.1 PORT=$port MBBIDE_PROJECTS_ROOT=/root/projects; " +
                "cd /opt/mochi-ide && exec node server/index.js"
        ),
        workdir = "/opt/mochi-ide"
    )
}
