# MochiBerry — Windows x86_64

Prebuilt MochiBerry runtime for 64-bit Windows (MinGW-w64). `usr/bin/mbjs.exe`,
`mbjsc.exe`, `cmochi.exe`; `usr/bin/node.cmd` (+ a `node` sh shim) is the
Node.js-compatible launcher backed by the Node layer in
`usr/lib/mochiberry/node/`. Native modules (`cmochicode_x86_64.dll`,
`mochinode_net_x86_64.dll`) live in `usr/lib/` and `usr/lib/mochiberry/`.

`mochiberry-windows-x86_64.tar.gz` is the runtime-only release artifact.
`mochiide-windows-x86_64.zip` is the **complete Mochi IDE for Windows**.

## MochiIDE.exe — the Windows app (no Kotlin/JVM)

`launcher/mochi_ide.c` builds `MochiIDE.exe`, a native Win32 launcher around the
MochiBerry binaries. The IDE server is `mbjs.exe` itself — there is no Kotlin
server and no JVM in the Windows build.

First run asks for consent:

```
Apakah kamu ingin menginstal MochiBerry agar IDE ini bisa bekerja dengan semestinya?
Do you want to install MochiBerry so this IDE works properly?

[Ya]  -> MochiBerry + IDE are copied to %LOCALAPPDATA%\MochiBerryIDE,
         Start Menu / Desktop shortcuts are created, the server starts and the
         browser opens on http://127.0.0.1:8080
[Tidak] -> the application closes; nothing is installed and nothing runs
```

The server keeps running in the background when the launcher exits (the IDE is
a service, not a paused window). Stop it with the Start Menu entry
"Stop IDE Server" or `MochiIDE.exe --stop`.

| command | meaning |
| --- | --- |
| `MochiIDE.exe` | run the IDE (install prompt on first run) |
| `MochiIDE.exe --yes` | accept the install without asking (scripted) |
| `MochiIDE.exe --no-browser` | start the server without opening the browser |
| `MochiIDE.exe --port <n>` | server port (default 8080) |
| `MochiIDE.exe --install-dir <d>` | install somewhere else |
| `MochiIDE.exe --portable` | run from the bundle folder without installing (dev) |
| `MochiIDE.exe --stop` | stop the running IDE server |
| `MochiIDE.exe --status` | report whether the IDE answers |
| `MochiIDE.exe --quiet` | no message boxes (CI / scripted installs) |

The launcher starts the server with `MBBIDE_PORT`, `MOCHI_SEVM_ROOT`,
`MOCHI_NATIVE_PATH` (bundled `usr/lib/mochiberry`), `MBJS_BIN` and
`MBJS_NO_EXIT_ON_REJECTION=1`, so the bundle never reaches for a system-wide
MochiBerry or Node.js install.

## MBBIDE StarterPack installer (Inno Setup)

`launcher/setup.iss` + `launcher/build-setup.sh` build a driver-style installer:
everything is bundled (no downloads at install time), every screen uses buttons,
and no PowerShell/cmd window is shown.

```
Welcome -> Cek Sistem -> Components -> install -> restart (jika perlu) -> Finish
```

Components:

| component | isi |
| --- | --- |
| `core` (wajib) | MBBIDE + MochiBerry runtime x86_64, shortcut Start Menu / Desktop |
| `wsl1` (disarankan) | Alpine minirootfs x86_64 diimpor sebagai distro WSL1 `MochiAlpine` |

Flow details:

- **Fixed install dir**: `%LOCALAPPDATA%\MochiBerryIDE` (matches the launcher;
  the directory page is disabled on purpose).
- **WSL1**: `dism` enables the `Microsoft-Windows-Subsystem-Linux` optional
  feature hidden. If Windows reports that a reboot is required, Setup registers
  a `RunOnce` entry, shows the standard Inno "restart now / later" page, and
  resumes automatically after the next logon with `/restart=1` to import the
  distro. The distro is never silently upgraded to WSL2.
- **Offline**: the rootfs (stock Alpine `3.22.2`, sha256 pinned) is embedded in
  the setup exe. Build a rootfs with MochiBerry inside via
  `mini-linux/build-rootfs.sh x86_64 <linux-x86_64-musl-prefix>` and pass it as
  `MBBIDE_ROOTFS=...`; the installer then verifies `/usr/bin/mbjs` inside the
  distro and logs the result.
- **Logs**: `%LOCALAPPDATA%\MBBIDE\setup.log` (also linked from the Start Menu).
  WSL failures show the tail of this log with Abort / Retry / Ignore.
- **Resume note**: the `RunOnce` entry is per-machine and runs for the next user
  who logs in; Windows will show one UAC prompt because Setup needs admin. Keep
  the setup file where it is until the resumed run finishes.
- **Uninstall**: stops the IDE server first and runs `wsl --unregister
  MochiAlpine` only when the installer created the distro (marker file
  `.wsl-imported`).
- **Requirements**: Windows 10 1607+ 64-bit (the runtime is x86_64 only; there
  is no 32-bit build). The running IDE server is stopped automatically before
  an upgrade; Inno's Restart Manager is not used.

Build:

```sh
sh windows-x86_64/launcher/build-setup.sh   # -> windows-x86_64/dist/MBBIDE-Setup-<version>-x64.exe
```

Requirements: Inno Setup 6.3+ (`ISCC.exe`; set `ISCC=` if not on the default
path), Git Bash with `curl` + `sha256sum`. The script stages the bundle with
`package.sh` when needed and picks the rootfs from `MBBIDE_ROOTFS`, then
`mini-linux/dist/alpine-minirootfs-x86_64.tar.gz`, then the pinned Alpine
download. `MBBIDE_REFRESH_ROOTFS=1` forces a fresh download.

## Build the Windows release

```sh
sh windows-x86_64/launcher/build.sh      # -> windows-x86_64/MochiIDE.exe
sh windows-x86_64/package.sh              # -> dist/MochiIDE-win-x64/ + mochiide-windows-x86_64.zip
sh windows-x86_64/launcher/build-setup.sh # -> dist/MBBIDE-Setup-<version>-x64.exe
```

Image layout:

```
MochiIDE-win-x64/
  MochiIDE.exe   native launcher
  usr/           MochiBerry runtime (mbjs.exe, mbjsc.exe, cmochi.exe, node layer, cmochicode dll)
  ide/           the IDE: src/ (mbjs server + frontend), public/ (workbench), lang/ (EN/ID packs),
                 themes/, templates/, vendor/sevm (mochinode + native plugins), node_modules/hono
  assets/        brand logos
```

## Smoke test

```sh
usr/bin/mbjs.exe -e 'console.log("mbjs ok", 6*7)'
usr/bin/node.cmd -e 'console.log("node layer ok", process.version)'
```

Full launcher smoke test (installs into a throwaway folder, starts the server,
stops it again):

```sh
cd windows-x86_64/dist/MochiIDE-win-x64
./MochiIDE.exe --yes --quiet --no-browser --install-dir /tmp/mhide --port 8091
curl -s http://127.0.0.1:8091/api/version
./MochiIDE.exe --stop --quiet --install-dir /tmp/mhide
```

Node-API addons (`*.node`) are not loaded on Windows yet — mochinapi is a
POSIX build (see `ide/mochi_modules/napi/`); the IDE falls back to a Node.js
install there (`src/server/rspackService.js`). Build a mochinapi for Windows
from `ide/mochi_modules/napi/src/mochinapi.c` to enable them.

## Rebuilding

```sh
sh ide/mochiberry/build.sh <libmochiberry> <cmochicode> /path/to/out   # MinGW gcc
MOCHI_TARGET_OS=windows MOCHI_TARGET_ARCH=x86_64 \
  sh ide/mochiberry/install-node-layer.sh /path/to/out
```
