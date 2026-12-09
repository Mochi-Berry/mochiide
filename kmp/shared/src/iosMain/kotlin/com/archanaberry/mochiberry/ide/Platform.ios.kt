package com.archanaberry.mochiberry.ide

import kotlin.experimental.ExperimentalNativeApi

@OptIn(ExperimentalNativeApi::class)
actual fun detectHost(): HostPlatform {
    val arch = when (Platform.cpuArchitecture) {
        CpuArchitecture.ARM64 -> CpuArch.AARCH64
        CpuArchitecture.X64 -> CpuArch.X86_64
        else -> CpuArch.UNKNOWN
    }
    return HostPlatform(OsFamily.IOS, arch)
}
