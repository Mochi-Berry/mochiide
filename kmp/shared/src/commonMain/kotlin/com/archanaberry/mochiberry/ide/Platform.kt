package com.archanaberry.mochiberry.ide

/** Mochi IDE identity shared by every host. */
object MochiIde {
    const val NAME = "Mochi IDE"
    val version: String get() = BuildConfig.VERSION
    /** Default ports: owner IDE (mbjs), Node backend (desktop fallback), the IDE inside the Android
     *  app's Alpine (mbjs, loopback only), hotspot lobby (one device per port above). */
    const val OWNER_PORT = 8080
    const val NODE_PORT = 3001
    const val ANDROID_PORT = 3001
    const val HOTSPOT_BASE_PORT = 9000
}

enum class OsFamily { WINDOWS, LINUX, MACOS, ANDROID, IOS, UNKNOWN }

enum class CpuArch(val alpine: String) {
    X86_64("x86_64"), AARCH64("aarch64"), ARMV7("armv7"), X86("x86"), UNKNOWN("");

    companion object {
        fun parse(raw: String): CpuArch = when (raw.trim().lowercase()) {
            "amd64", "x86_64", "x64" -> X86_64
            "aarch64", "arm64", "arm64-v8a" -> AARCH64
            "arm", "armv7", "armv7l", "armeabi-v7a" -> ARMV7
            "x86", "i386", "i686" -> X86
            else -> UNKNOWN
        }
    }
}

data class HostPlatform(val os: OsFamily, val arch: CpuArch, val osVersion: String = "") {
    val isDesktop: Boolean get() = os == OsFamily.WINDOWS || os == OsFamily.LINUX || os == OsFamily.MACOS
    val isMobile: Boolean get() = os == OsFamily.ANDROID || os == OsFamily.IOS
}

/** Implemented per target (jvmMain distinguishes desktop JVM from Android at runtime). */
expect fun detectHost(): HostPlatform
