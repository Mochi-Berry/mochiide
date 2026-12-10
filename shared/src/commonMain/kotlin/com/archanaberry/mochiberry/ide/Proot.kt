package com.archanaberry.mochiberry.ide

/**
 * proot invocation for the Android Alpine userland.
 *
 * On Android 10+ apps may only exec() files from their native library dir, so proot and its
 * loader ship as `libproot.so` / `libproot-loader.so` in the APK (jniLibs) and are referenced by
 * absolute path. The loader is passed through PROOT_LOADER; PROOT_TMP_DIR must be app-writable.
 */
data class ProotLayout(
    val prootBinary: String,
    val loader: String?,
    val rootfs: String,
    val tmpDir: String,
    val libDir: String?,
    val homeInGuest: String = "/root",
    val binds: List<Pair<String, String>> = emptyList()
)

object Proot {
    const val GUEST_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

    /** argv to run [command] (default: a login shell) inside the Alpine rootfs. */
    fun argv(layout: ProotLayout, command: List<String> = listOf("/bin/sh", "-l"), workdir: String? = null): List<String> {
        val args = mutableListOf(
            layout.prootBinary,
            "--kill-on-exit",
            "--link2symlink",   // hard links are not allowed in app storage
            "-0",               // fake root: apk works without real root
            "-r", layout.rootfs,
            "-b", "/dev",
            "-b", "/proc",
            "-b", "/sys",
            "-b", "${layout.tmpDir}:/dev/shm",
            "-w", workdir ?: layout.homeInGuest
        )
        for ((host, guest) in layout.binds) {
            args += "-b"
            args += if (host == guest) host else "$host:$guest"
        }
        args += listOf("/usr/bin/env", "-i", "HOME=${layout.homeInGuest}", "PATH=$GUEST_PATH", "TERM=xterm-256color", "LANG=C.UTF-8")
        args += command
        return args
    }

    /** Environment for the proot process itself (host side). */
    fun env(layout: ProotLayout): Map<String, String> = buildMap {
        put("PROOT_TMP_DIR", layout.tmpDir)
        layout.loader?.let { put("PROOT_LOADER", it) }
        layout.libDir?.let { put("LD_LIBRARY_PATH", it) }
        // Never set PROOT_NO_SECCOMP here: proot disables seccomp acceleration when the variable
        // merely exists (any value), which makes every syscall much slower.
    }
}
