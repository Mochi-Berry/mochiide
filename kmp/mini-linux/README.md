# Mochi Mini-Linux (Alpine proot, ~10 MB)

Mochi IDE is built for desktops, but the same frontend + KMP backend can serve phones and
tablets. iOS has no system terminal, so we ship a Linux userland instead of pretending
one exists. This folder holds everything needed to build and install that rootfs.

## What it is

- Alpine Linux 3.21 (`musl` + `busybox`) — **~10 MB** compressed, no kernel of its own.
- Runs **hosted** under `proot` (user-space `chroot`, no root, no KVM):
  - Android/Termux: `proot-distro` or the manual `proot` below.
  - Linux/macOS/WSL: raw `proot -S`.
  - iOS: use [iSH](https://ish.app) (Alpine in an x86 emulator) with this rootfs,
    or a sideloaded terminal with proot support. There is no App-Store-safe proot on
    stock iOS — the honest path is iSH plus this rootfs, or running the KMP backend
    on a reachable host and using iOS as a thin terminal.

## Build

Requires Docker or Podman. Nothing else on the host.

```sh
./build-rootfs.sh aarch64          # Android phones/tablets (arm64)
./build-rootfs.sh x86_64           # iSH / x86 hosts
./build-rootfs.sh aarch64 --with-node   # add Node runtime for the KMP backend (~28 MB more)
```

Output: `dist/alpine-minirootfs-<arch>.tar.gz`. Check the coin with `sha256sum`.

## Install on Android (Termux)

```sh
pkg update && pkg install proot-distro
proot-distro install alpine        # stock Alpine from Termux's index
# or use this build:
proot-distro install --override ./alpine-minirootfs-aarch64.tar.gz mochi-mini
proot-distro login mochi-mini
```

Manual unpack instead:

```sh
mkdir -p ~/mini && tar -xzf alpine-minirootfs-aarch64.tar.gz -C ~/mini
proot -0 -r ~/mini -b /dev -b /proc -b /sys -w /root /bin/sh -l
```

Inside, run the IDE backend (needs the network for nothing else):

```sh
apk add --no-cache busybox ca-certificates   # already present
# copy the KMP backend dist (or the app at the repo root) into the rootfs, then:
./mochi-backend                                # listens on 127.0.0.1:3911
```

On-device access from the phone's browser: `http://127.0.0.1:3911` (or `http://0.0.0.0:3911`
for LAN + `/healthz`). Binding publicly is at your own risk — keep 127.0.0.1 behind SSH or
a VPN.

## Install on iOS

1. Install **iSH** (App Store). iSH ships an Alpine rootfs; for a small custom one,
   import `alpine-minirootfs-x86_64.tar.gz` via iSH's filesystem import
   (Files app → iSH → `root/` → your rootfs).
2. In iSH, `apk update` and use `apk add` for anything else you need.
3. To run the KMP IDE backend you need a JVM — iSH is x86 emulation and prefers small
   static musl binaries; the practical path is running the **Node Hono server**
   (`server/`) with `node server/index.js` after `apk add nodejs`, or using the
   **KMP JVM server** on a reachable host (PC/Android) and pointing the iOS browser at it.

## Size budget

| Layer | Size |
|---|---|
| alpine base + busybox + musl | ~3.2 MB |
| ca-certificates + tzdata-utils | ~0.5 MB |
| gzip-compressed total (aarch64) | ~4–6 MB typical, **≤ 16 MB budget** |

Optional: `--with-node` adds `nodejs-current` (+~28 MB) since Mochi Tooling (mbjs/HVM)
and the Node UI server expect Node. The pure-Kotlin KMP path does **not** need Node.

## Security notes

- The rootfs is not a security boundary. proot gives no isolation; treat it like a
  regular process tree under the Android/iOS sandbox.
- No secrets in the rootfs. IDE tokens stay in `.ide/` (git-ignored).
- Builds are reproducible if you pin the alpine tag (currently `3.21`).

## Build without Docker (used for the Android APK)

```sh
node kmp/mini-linux/build-rootfs.mjs --arch aarch64 --cache <download-cache-dir>
```

Resolves the packages (default `nodejs,npm,git,bash,util-linux-misc`) and every dependency from
Alpine's APKINDEX, verifies each `.apk` (control SHA1 = APKINDEX `C:`, data SHA256 = `.PKGINFO`
`datahash`), merges them into the minirootfs with a real `/lib/apk/db/installed`, and writes
`kmp/androidApp/src/main/jniLibs/arm64-v8a/libmochirootfs.so` (tar.gz) + a `.manifest.json`.
Runs on Windows, Linux and macOS (Node 18+), no emulation needed.
