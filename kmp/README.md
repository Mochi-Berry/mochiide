# Mochi IDE — Kotlin Multiplatform hosts (v0.0.2_alpha)

The IDE itself is the web workbench in `../public` served by an IDE server. This folder holds
the native hosts that start that server and give every platform a terminal.

| Platform | IDE server | Terminal |
|---|---|---|
| Windows | `mbjs` (`src/server.js`) or the Node backend | cmd / PowerShell via ConPTY |
| Linux / macOS | `mbjs` if installed, else Node backend (`server/`) | bash/zsh with a real PTY (`script`) |
| Android | Node backend **inside Alpine Linux** under proot | Alpine shell (`apk add …` on demand) |
| iOS | none (sandbox forbids exec/ptrace) | **remote**: connect to a PC/Android host over the hotspot (port 9000+) |

Android ships no shell for users, so the app downloads the official **Alpine minirootfs**
(~3 MB download, ~10 MB on disk, verified with the sha256 from Alpine's
`latest-releases.yaml`) and runs it with **proot** (no root). proot, its loader and libtalloc come
from the Termux package repository and are packaged as `jniLibs` (Android 10+ only allows exec
from the native library dir).

## Modules

- `shared` — KMP core (`commonMain`: platform/terminal/server plans, Alpine release parser,
  proot command line, remote-host parser; `jvmMain`: verified download + tar.gz extractor;
  `iosMain`). Targets: JVM (desktop and Android) and iOS (declared on macOS hosts only).
- `desktopApp` — `mochi-ide` launcher: starts or reuses the IDE server and opens the browser.
- `androidApp` — WebView host + Alpine/proot boot (included with `-Pmochi.android=true`).
- `iosApp` — SwiftUI + WKWebView remote client (`xcodegen` spec).

## Build

```sh
cd kmp
./gradlew :shared:jvmTest :desktopApp:installDist      # desktop (any OS, JDK 17+)
desktopApp/build/install/mochi-ide/bin/mochi-ide --plan
desktopApp/build/install/mochi-ide/bin/mochi-ide        # run the IDE
desktopApp/build/install/mochi-ide/bin/mochi-ide --flush  # "Delete cache" on the running server
```

Android and iOS are built by CI (`.github/workflows/kmp.yml`):

```sh
bash scripts/ci/prepare-android-assets.sh               # from the repo root (Linux)
cd kmp && ./gradlew -Pmochi.android=true :androidApp:assembleDebug
./gradlew :shared:linkReleaseFrameworkIosArm64          # macOS
```

## Version

`gradle.properties` (`mochi.version`), `../src/version.js` and `../package.json` carry the same
version. The running server reports it at `/api/version`; the status bar shows it next to
**🧹 Delete cache**.
