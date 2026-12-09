// Android host for Mochi IDE. Built on CI (see .github/workflows/kmp.yml):
//   ./gradlew -Pmochi.android=true :androidApp:assembleDebug
// CI first runs scripts/ci/prepare-android-assets.sh (proot from Termux packages -> jniLibs, IDE
// web/server bundle -> assets/mochi-ide.zip) and node kmp/mini-linux/build-rootfs.mjs (Alpine rootfs
// with node, npm, git, bash and `script` preinstalled -> jniLibs/arm64-v8a/libmochirootfs.so).
plugins {
    id("com.android.application") // version from the root buildscript classpath
}

val mochiVersion = providers.gradleProperty("mochi.version").get()
val mochiVersionCode = providers.gradleProperty("mochi.versionCode").get().toInt()

android {
    namespace = "com.archanaberry.mochiberry.ide.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.archanaberry.mochiberry.ide"
        minSdk = 26 // java.nio.file symlinks for the rootfs extractor
        // 28 on purpose (like Termux): apps targeting 29+ may not execute/mmap-exec files from
        // their data dir (SELinux W^X), which is exactly what proot does with the Alpine rootfs.
        // Sideload/CI distribution only; not a Play Store target.
        targetSdk = 28
        versionCode = mochiVersionCode
        versionName = mochiVersion
        ndk { abiFilters += listOf("arm64-v8a") }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        // proot must exist as a real file in nativeLibraryDir: Android 10+ only allows exec()
        // from there (W^X), so native libs are extracted at install time.
        jniLibs {
            useLegacyPackaging = true
            // libmochirootfs.so is the embedded Alpine rootfs (tar.gz), not an ELF: never strip it.
            keepDebugSymbols += "**/libmochirootfs.so"
        }
    }
}

dependencies {
    implementation(project(":shared"))
}
