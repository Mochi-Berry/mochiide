package com.archanaberry.mochiberry.ide

import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertTrue

/**
 * Extracts the rootfs built by kmp/mini-linux/build-rootfs.mjs (the one embedded in the APK as
 * libmochirootfs.so), when it exists, exactly like the Android app does.
 */
class EmbeddedRootfsTest {
    @Test
    fun extractsTheEmbeddedRootfs() {
        val so = File("../androidApp/src/main/jniLibs/arm64-v8a/libmochirootfs.so")
        if (!so.isFile) {
            println("skipped: ${so.path} not built (run node kmp/mini-linux/build-rootfs.mjs)")
            return
        }
        val dir = Files.createTempDirectory("mochi-rootfs").toFile()
        try {
            var lastProgress = 0L
            so.inputStream().use { TarGz.extract(it, dir) { lastProgress = it } }
            assertTrue(lastProgress > so.length() / 2, "progress reported ($lastProgress of ${so.length()})")
            // apk keeps working on the device: apk, busybox (wget), CA certs, repositories, DNS.
            for (f in listOf("sbin/apk", "bin/busybox", "lib/ld-musl-aarch64.so.1", "etc/ssl/certs/ca-certificates.crt",
                    "etc/apk/repositories", "etc/resolv.conf", "lib/apk/db/installed")) {
                assertTrue(File(dir, f).exists() || Files.isSymbolicLink(File(dir, f).toPath()), "missing $f")
            }
            assertTrue(File(dir, "etc/apk/repositories").readText().contains("/main"), "apk repositories configured")
            assertTrue(Files.isSymbolicLink(File(dir, "bin/sh").toPath()), "busybox applets stay symlinks")
            assertTrue(Files.isSymbolicLink(File(dir, "usr/bin/wget").toPath()), "wget via busybox")
            val full = File(dir, AlpineRelease.MBJS_IN_ROOTFS).exists()
            // The ready marker exists exactly when MochiBerry is built in; Node.js never is.
            assertTrue(File(dir, "etc/mochi-ide-ready").exists() == full, "ready marker matches MochiBerry presence")
            assertTrue(!File(dir, "usr/lib/node_modules/npm").exists(), "no npm in the rootfs")
            if (full) assertTrue(File(dir, "usr/lib/libmbjs.so").exists(), "libmbjs.so next to mbjs")
            val size = Files.walk(dir.toPath()).use { s -> s.filter { Files.isRegularFile(it, java.nio.file.LinkOption.NOFOLLOW_LINKS) }.mapToLong { Files.size(it) }.sum() }
            println("rootfs on disk: ${size / 1048576} MB (${if (full) "with MochiBerry" else "plain"}), embedded: ${so.length() / 1048576} MB")
            assertTrue(size < 64L * 1048576, "rootfs stays compact ($size bytes)")
        } finally {
            dir.deleteRecursively()
        }
    }
}
