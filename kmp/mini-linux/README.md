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
./build-rootfs.sh aarch64 ./mochiberry   # + MochiBerry (mbjs, cmochi, `node` = Node layer)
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
   static musl binaries; the practical path is the **mbjs backend** from a rootfs built
   with a `linux-x86_64-musl` MochiBerry prefix (`cd /opt/mochi-ide && mbjs -m src/server.js`),
   or the **KMP JVM server** on a reachable host (PC/Android) with the iOS browser pointed at it.

## Size budget

| Layer | Size |
|---|---|
| alpine base + busybox + musl | ~3.2 MB |
| ca-certificates + tzdata-utils | ~0.5 MB |
| gzip-compressed total (aarch64) | ~4–6 MB typical, **≤ 16 MB budget** |

There is **no Node.js** in this rootfs, and nothing installs it. MochiBerry is the
JavaScript runtime (about 1.3 MB gz for aarch64, Node layer included):

| Path | What |
|---|---|
| `/usr/bin/mbjs`, `mbjsc`, `cmochi`, `/usr/lib/libmbjs.so` | engine, compiler, JS→C |
| `/usr/bin/node` | `mbjs -m /usr/lib/mochiberry/node/_run.js "$@"`: Node's CLI and builtins |
| `/usr/lib/mochiberry/node/` | `fs`, `http`, `net`, `child_process`, `crypto`, `zlib`, `module` (CJS), … |
| `/usr/lib/mochiberry/napi/` | Node-API for `.node` addons (e.g. `@rspack/binding`) via dynalib's `napi` ABI |
| `/usr/lib/mochiberry/mochinode_net/`, `mochiproc.so` | sockets, terminal (forkpty) |

So `node`, `rsbuild build` and `rsbuild dev` work as on Node. `npm` is not included; fetch
packages on a host, or `apk add npm` only if you accept the Node.js it pulls in.

## Security notes

- The rootfs is not a security boundary. proot gives no isolation; treat it like a
  regular process tree under the Android/iOS sandbox.
- No secrets in the rootfs. IDE tokens stay in `.ide/` (git-ignored).
- Builds are reproducible if you pin the alpine tag (currently `3.21`).

## Build without Docker (used for the Android APK)

```sh
node kmp/mini-linux/build-rootfs.mjs --arch aarch64 --minimal --cache <download-cache-dir> \
     --mochiberry <prefix>     # unpacked mochiberry-linux-aarch64-musl.tar.gz (holds usr/)
```

Resolves the packages (`--packages`, default `bash,git,curl`; none with `--minimal`) and every
dependency from Alpine's APKINDEX, verifies each `.apk` (control SHA1 = APKINDEX `C:`, data
SHA256 = `.PKGINFO` `datahash`), merges them into the minirootfs with a real
`/lib/apk/db/installed`, installs the MochiBerry prefix under `/usr` (engine + Node layer, see
above), and writes `kmp/androidApp/src/main/jniLibs/arm64-v8a/libmochirootfs.so` (tar.gz) + a
`.manifest.json`. `/etc/mochi-ide-ready` records `runtime=mochiberry` and
`node=mochiberry-node-layer`. The builder itself is a host tool (CI runs it with Node.js on the
runner); nothing of it ends up in the rootfs.
