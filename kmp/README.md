# Mochi IDE — Kotlin Multiplatform hosts (v0.0.2_alpha)

The IDE itself is the web workbench in `../public` served by an IDE server. This folder holds
the native hosts that start that server and give every platform a terminal.

| Platform | IDE server | Terminal |
|---|---|---|
| Windows | **`mochi-ide.exe`** — single-binary Kotlin server (GraalVM native-image), UI embedded | cmd, Windows PowerShell, PowerShell 7, Git Bash, WSL |
| Linux / macOS | **`mochi-ide`** — the same single binary | bash / zsh / sh with a real PTY (`script`) |

### Desktop: one file, OS web engine

`mochi-ide.exe` / `mochi-ide` (module `server/`) needs no Java, Node or mbjs: the workbench is
embedded, the workspace API is a port of the Node backend, and terminals use the OS shells
directly (no proot). Double-click it: it picks a free port (8080…8099) and opens the IDE in an
app window of the **operating system's own web engine** — Microsoft Edge `--app` on Windows (the
Chromium runtime shipped with Windows 10/11, same engine as WebView2), Chromium/Chrome/Edge
`--app` on Linux/macOS, else the default browser. Closing the window stops the server. No Electron.

```
mochi-ide.exe                       # serve + open the app window
mochi-ide.exe --no-window --port 8090 --host 0.0.0.0 --projects D:\code
```

Shells on pipes (cmd, PowerShell, Git Bash) get a server-side line discipline (echo, backspace,
Ctrl+C) so they behave like a terminal; WSL and Linux/macOS shells run on a real PTY.
| Android | Node backend **inside Alpine Linux** under proot | Alpine shell (`apk add …` works too) |
| iOS | none (sandbox forbids exec/ptrace) | **remote**: connect to a PC/Android host over the hotspot (port 9000+) |

## Android: everything embedded

Android ships no shell for users, so the APK **embeds** a small Linux userland:

- `libmochirootfs.so` — the official Alpine minirootfs (aarch64, sha256-verified): **~4 MB** in
  the APK, ~8 MB unpacked. It already contains `apk`, `wget` (busybox), CA certificates and the
  main/community repositories, so on the **first launch** the app runs
  `apk add nodejs npm git bash util-linux-misc` once (needs internet; shown on the splash).
  Built by `mini-linux/build-rootfs.mjs --minimal`. Without `--minimal` the builder preinstalls
  those packages instead (~41 MB APK, fully offline first launch).
- `libproot.so`, `libproot-loader.so`, `libtalloc.so` — proot from the Termux repository.

Everything ships as `jniLibs` because Android only allows exec from the native library dir, and
the app targets SDK 28 (like Termux): newer targets forbid executing files from app storage, which
is what proot does with the rootfs.

Boot: splash (logo, version, progress) → unpack the rootfs and, on the first launch, apk-install
node (update only re-unpacks) → start the
Node IDE server inside proot → show the WebView as soon as the workbench has rendered. Errors are
shown on the splash with the log tail and a Retry button (full log: `files/boot.log`).

Window: edge-to-edge. Status and navigation bars are transparent with dark icons; the pastel page
background is drawn behind them. The measured bar / cutout / keyboard insets are pushed into the
page as `--mochi-inset-top|right|bottom|left` CSS variables, so the workbench sits flush against
the bars. `window.MochiAndroid.toggleFullscreen()` (status-bar ⛶ button, F11, Back to exit) hides
the bars and the workbench becomes flush with every screen edge.

## Modules

- `shared` — KMP core (`commonMain`: platform/terminal/server plans, Alpine release parser,
  proot command line, remote-host parser; `jvmMain`: verified download + tar.gz extractor;
  `iosMain`). Targets: JVM (desktop and Android) and iOS (declared on macOS hosts only).
- `server` — the single-binary desktop server (`mochi-ide.exe` / `mochi-ide`), see above.
- `desktopApp` — legacy JVM launcher for a source checkout (starts the mbjs/Node server).
- `androidApp` — WebView host + embedded Alpine/proot boot (included with `-Pmochi.android=true`).
- `iosApp` — SwiftUI + WKWebView remote client (`xcodegen` spec).
- `mini-linux` — rootfs builders (`build-rootfs.mjs`: no Docker; `build-rootfs.sh`: Docker).

## Build

```sh
cd kmp
./gradlew :server:test :server:serverJar                # single-binary server (jar)
java -jar server/build/libs/mochi-ide-server.jar        # run it on a JVM
native-image -jar server/build/libs/mochi-ide-server.jar -o mochi-ide   # GraalVM: one native file
./gradlew :shared:jvmTest :desktopApp:installDist      # legacy launcher (any OS, JDK 17+)
desktopApp/build/install/mochi-ide/bin/mochi-ide --plan
desktopApp/build/install/mochi-ide/bin/mochi-ide        # run the IDE
desktopApp/build/install/mochi-ide/bin/mochi-ide --flush  # "Delete cache" on the running server
```

Android and iOS are built by CI (`.github/workflows/kmp.yml`):

```sh
bash scripts/ci/prepare-android-assets.sh               # from the repo root (Linux): proot + IDE bundle
node kmp/mini-linux/build-rootfs.mjs --arch aarch64 --minimal  # embedded rootfs (any OS)
cd kmp && ./gradlew -Pmochi.android=true :androidApp:assembleDebug
./gradlew :shared:linkReleaseFrameworkIosArm64          # macOS
```

## Version

`gradle.properties` (`mochi.version`), `../src/version.js` and `../package.json` carry the same
version. The running server reports it at `/api/version`; the status bar shows it next to
**🧹 Delete cache**.
