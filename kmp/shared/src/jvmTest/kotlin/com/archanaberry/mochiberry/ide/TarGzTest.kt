package com.archanaberry.mochiberry.ide

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.zip.GZIPOutputStream
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class TarGzTest {
    /** Tiny ustar writer for test fixtures. */
    private class TarWriter {
        val out = ByteArrayOutputStream()
        fun entry(name: String, type: Char, data: ByteArray = ByteArray(0), mode: Int = 0b110_100_100, link: String = "") {
            val h = ByteArray(512)
            fun put(s: String, off: Int, len: Int) { s.toByteArray().copyInto(h, off, 0, minOf(len, s.length)) }
            fun octal(v: Long, off: Int, len: Int) = put(v.toString(8).padStart(len - 1, '0'), off, len - 1)
            put(name, 0, 100)
            octal(mode.toLong(), 100, 8)
            octal(0, 108, 8); octal(0, 116, 8)
            octal(data.size.toLong(), 124, 12)
            octal(0, 136, 12)
            h[156] = type.code.toByte()
            put(link, 157, 100)
            put("ustar\u0000", 257, 6); put("00", 263, 2)
            for (i in 148 until 156) h[i] = ' '.code.toByte()
            octal(h.sumOf { it.toInt() and 0xff }.toLong(), 148, 7)
            out.write(h)
            out.write(data)
            val pad = (512 - data.size % 512) % 512
            out.write(ByteArray(pad))
        }
        fun gz(): ByteArray {
            out.write(ByteArray(1024))
            val bos = ByteArrayOutputStream()
            GZIPOutputStream(bos).use { it.write(out.toByteArray()) }
            return bos.toByteArray()
        }
    }

    @Test
    fun extractsFilesDirsSymlinksHardlinksAndModes() {
        val dir = Files.createTempDirectory("mochi-tar").toFile()
        try {
            val t = TarWriter()
            t.entry("./bin/", '5', mode = 0b111_101_101)
            t.entry("./bin/busybox", '0', "#!/bin/sh\necho busybox\n".toByteArray(), mode = 0b111_101_101)
            t.entry("./bin/sh", '2', link = "busybox")
            t.entry("./etc/os-release", '0', "ID=alpine\n".toByteArray())
            t.entry("./etc/alpine-release", '1', link = "./etc/os-release")
            TarGz.extract(ByteArrayInputStream(t.gz()), dir)

            val busybox = File(dir, "bin/busybox")
            assertTrue(busybox.isFile && busybox.canExecute())
            assertTrue(Files.isSymbolicLink(File(dir, "bin/sh").toPath()))
            assertEquals("busybox", Files.readSymbolicLink(File(dir, "bin/sh").toPath()).toString())
            assertEquals("ID=alpine\n", File(dir, "etc/alpine-release").readText())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun blocksPathTraversal() {
        val dir = Files.createTempDirectory("mochi-tar").toFile()
        try {
            val t = TarWriter()
            t.entry("../escape.txt", '0', "x".toByteArray())
            assertFailsWith<IOException> { TarGz.extract(ByteArrayInputStream(t.gz()), dir) }
            assertTrue(!File(dir.parentFile, "escape.txt").exists())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun detectsDesktopHost() {
        val host = detectHost()
        assertTrue(host.isDesktop, "tests run on a desktop JVM: $host")
    }
}
