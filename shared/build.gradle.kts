import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    kotlin("multiplatform")
}

val isMacHost = System.getProperty("os.name").lowercase().contains("mac")

kotlin {
    // One JVM artifact serves both the desktop launcher and the Android app (Android consumes
    // `jvm` variants), so the core logic is written once in commonMain + jvmMain.
    jvm {
        compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
    }

    if (isMacHost) {
        listOf(iosArm64(), iosSimulatorArm64()).forEach { target ->
            target.binaries.framework {
                baseName = "MochiShared"
                isStatic = true
            }
        }
    }

    sourceSets {
        commonTest.dependencies {
            implementation(kotlin("test"))
        }
    }
}

// Generated build constants (version) for every target.
val generateBuildConfig by tasks.registering {
    val out = layout.buildDirectory.dir("generated/buildconfig/commonMain/kotlin")
    val ver = project.version.toString()
    inputs.property("version", ver)
    outputs.dir(out)
    doLast {
        val f = out.get().file("com/archanaberry/mochiberry/ide/BuildConfig.kt").asFile
        f.parentFile.mkdirs()
        f.writeText(
            """
            |package com.archanaberry.mochiberry.ide
            |
            |/** Generated from gradle.properties (mochi.version). */
            |object BuildConfig {
            |    const val VERSION: String = "$ver"
            |}
            |""".trimMargin()
        )
    }
}
kotlin.sourceSets.commonMain { kotlin.srcDir(generateBuildConfig) }
