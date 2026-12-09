// Android host for Mochi IDE. Built on CI (see .github/workflows/kmp.yml):
//   ./gradlew -Pmochi.android=true :androidApp:assembleDebug
// CI first runs scripts/ci/prepare-android-assets.sh, which puts proot (from Termux packages)
// into src/main/jniLibs and the IDE web/server bundle into src/main/assets/mochi-ide.zip.
plugins {
    id("com.android.application") // version from the root buildscript classpath
}

val mochiVersion = providers.gradleProperty("mochi.version").get()
val mochiVersionCode = providers.gradleProperty("mochi.versionCode").get().toInt()

android {
    namespace = "id.mochiberry.ide.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "id.mochiberry.ide"
        minSdk = 26 // java.nio.file symlinks for the rootfs extractor
        targetSdk = 36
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
        jniLibs { useLegacyPackaging = true }
    }
}

dependencies {
    implementation(project(":shared"))
}
