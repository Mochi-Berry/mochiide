#!/usr/bin/env bash
# Mochi IDE for Linux: one folder with MochiBerry (the engine + Node layer) and the IDE, so no
# Node.js, Java or npm is needed on the machine.
#
#   sh ide/scripts/ci/package-linux.sh <target> <mochiberry-prefix> [out-dir]
#
#   <target>            linux-x86_64-musl | linux-x86_64-gnu | linux-aarch64-musl | linux-aarch64-gnu
#   <mochiberry-prefix> folder holding usr/ (what ide/scripts/ci/mochiberry-build.sh produces)
#   [out-dir]           default: dist
#
# Result:
#   <out>/MochiIDE-<version>-<target>/      (version from ide/src/version.js, e.g. 0.0.5_alpha)
#     mochi-ide        launcher (sh): starts the server and opens the IDE in a browser
#     usr/             MochiBerry: bin/{mbjs,mbjsc,cmochi,node}, lib/libmbjs.so, lib/mochiberry/...
#                      (mbjs finds libmbjs.so through its $ORIGIN/../lib rpath)
#     ide/             the IDE: src/ (mbjs server + web UI), public/, lang/, themes/, extensions/,
#                      templates/, vendor/, mochi_modules/, node_modules/hono
#     README.txt
#   <out>/MochiIDE-<version>-<target>.tar.gz   (tar keeps the usr/lib64 symlinks and exec bits)
#
# musl builds need the musl loader (/lib/ld-musl-<arch>.so.1): Alpine, Void musl, postmarketOS.
# gnu builds run on glibc distributions (Debian/Ubuntu, Fedora, Arch/Artix, ...).
set -euo pipefail

TARGET=${1:?target, e.g. linux-x86_64-musl}
MB=${2:?MochiBerry prefix (folder with usr/)}
OUT=${3:-dist}
case "$TARGET" in linux-*) ;; *) echo "not a Linux target: $TARGET" >&2; exit 1 ;; esac

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"   # repository root (holds ide/)
IDE="$ROOT/ide"
MB="$(cd "$MB" && pwd)"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
VERSION=$(sed -n 's/.*MOCHI_IDE_VERSION *= *"\([^"]*\)".*/\1/p' "$IDE/src/version.js")
[ -n "$VERSION" ] || { echo "::error::no MOCHI_IDE_VERSION in ide/src/version.js" >&2; exit 1; }
NAME="MochiIDE-$VERSION-$TARGET"
STAGE="$OUT/$NAME"

for f in usr/bin/mbjs usr/bin/node usr/lib/libmbjs.so usr/lib/mochiberry/node/_run.js usr/lib/mochiberry/mochiproc.so; do
  [ -e "$MB/$f" ] || { echo "::error::$f missing from the MochiBerry prefix $MB" >&2; exit 1; }
done
[ -f "$IDE/src/server.js" ] || { echo "::error::no ide/src/server.js in $ROOT" >&2; exit 1; }

rm -rf "$STAGE" "$OUT/$NAME.tar.gz"
mkdir -p "$STAGE/ide"
(cd "$MB" && tar cf - usr) | (cd "$STAGE" && tar xf -)

# Same file set as the Android bundle (prepare-android-assets.sh): sources only, no build output
# of other platforms (.dll/.o/.dylib) and no Windows-only ConPTY helper.
cd "$IDE"
for d in src public lang themes extensions vendor mochi_modules templates; do
  [ -d "$d" ] || continue
  tar cf - --exclude='*.o' --exclude='*.obj' --exclude='*.dll' --exclude='*.exe' --exclude='*.dylib' \
    --exclude='mochi_modules/*/test' --exclude='mochi_modules/mochibake' --exclude='src/native/conpty' \
    "$d" | (cd "$STAGE/ide" && tar xf -)
done
cp package.json "$STAGE/ide/"
# the only npm package the server imports (by path): pure JS, copied, nothing is installed
dst="$STAGE/ide/node_modules/hono"
mkdir -p "$dst"
if [ -f node_modules/hono/package.json ]; then
  cp -r node_modules/hono/package.json node_modules/hono/dist "$dst/"
else
  ver=$(sed -n '/"node_modules\/hono"/,/}/s/.*"version": *"\([^"]*\)".*/\1/p' package-lock.json | head -1)
  tmp=$(mktemp -d)
  curl -fsSL "https://registry.npmjs.org/hono/-/hono-$ver.tgz" -o "$tmp/hono.tgz"
  tar xzf "$tmp/hono.tgz" -C "$dst" --strip-components=1 package/package.json package/dist
  rm -rf "$tmp"
fi
[ -f "$dst/dist/index.js" ] || { echo "::error::bundle is missing node_modules/hono/dist/index.js" >&2; exit 1; }

cat > "$STAGE/mochi-ide" <<'SH'
#!/bin/sh
# Mochi IDE (Linux): starts the mbjs server of this folder and opens the IDE in a browser.
#   mochi-ide [--port N] [--host ADDR] [--projects DIR] [--no-window] [--stop]
self=$0
while [ -L "$self" ]; do
  l=$(readlink "$self")
  case $l in /*) self=$l ;; *) self=$(dirname "$self")/$l ;; esac
done
here=$(cd "$(dirname "$self")" && pwd)
port=${MBBIDE_PORT:-8080}
host=${MBBIDE_HOST:-127.0.0.1}
projects=${MBBIDE_PROJECTS_ROOT:-$HOME/MochiProjects}
window=1
stop=0
while [ $# -gt 0 ]; do
  case $1 in
    --port) port=$2; shift ;;
    --host) host=$2; shift ;;
    --projects) projects=$2; shift ;;
    --no-window) window=0 ;;
    --stop) stop=1 ;;
    -h|--help) sed -n '2,3p' "$self"; exit 0 ;;
    *) echo "mochi-ide: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
pidfile=$here/ide/.ide/server.pid
if [ $stop = 1 ]; then
  [ -f "$pidfile" ] && kill "$(cat "$pidfile")" 2>/dev/null && rm -f "$pidfile" && echo "stopped" && exit 0
  echo "not running"; exit 1
fi
if ! "$here/usr/bin/mbjs" -e '' >/dev/null 2>&1; then
  echo "mochi-ide: $here/usr/bin/mbjs does not start on this system." >&2
  case $(basename "$here") in
    *musl*) echo "  This is the musl build: it needs the musl loader (Alpine, Void musl), or take the -gnu build." >&2 ;;
    *gnu*) echo "  This is the glibc build: on Alpine/musl systems take the -musl build." >&2 ;;
  esac
  exit 1
fi
mkdir -p "$projects" "$here/ide/.ide"
url="http://$host:$port/"
[ "$host" = 0.0.0.0 ] && url="http://127.0.0.1:$port/"
# native modules (mochinode_net, mochiproc, napi) live in this folder, not in /usr/lib/mochiberry
export PATH="$here/usr/bin:$PATH" MBJS_BIN="$here/usr/bin/mbjs" MOCHI_NODE_BIN="$here/usr/bin/node" \
  MOCHI_NATIVE_PATH="$here/usr/lib/mochiberry${MOCHI_NATIVE_PATH:+:$MOCHI_NATIVE_PATH}" MBBIDE_HOST="$host" MBBIDE_PORT="$port" \
  MBBIDE_PROJECTS_ROOT="$projects" MBBIDE_WORKSPACE_ROOT="$projects" MBJS_NO_EXIT_ON_REJECTION=1 \
  TMPDIR=${TMPDIR:-/tmp}
# terminal (forkpty), as the Android app does
[ -f "$here/usr/lib/mochiberry/mochiproc.so" ] && export MOCHIPROC_PATH="$here/usr/lib/mochiberry/mochiproc.so"
cd "$here/ide"
if [ $window = 1 ]; then
  (
    i=0
    while [ $i -lt 60 ]; do
      if (command -v curl >/dev/null && curl -fs -o /dev/null "${url}api/version") ||
         (command -v wget >/dev/null && wget -q -O /dev/null "${url}api/version"); then
        for b in xdg-open sensible-browser x-www-browser chromium firefox; do
          command -v $b >/dev/null 2>&1 && { $b "$url" >/dev/null 2>&1 & break; }
        done
        break
      fi
      sleep 0.5; i=$((i + 1))
    done
  ) &
fi
echo "Mochi IDE: $url  (projects: $projects)"
echo $$ > "$pidfile"
exec "$here/usr/bin/mbjs" -m src/server.js
SH
chmod 0755 "$STAGE/mochi-ide"

cat > "$STAGE/README.txt" <<EOF
MochiBerry BundleIDE (Mochi IDE) $VERSION - $TARGET
=========================================================

Jalankan / Run:
  ./mochi-ide                     server + buka IDE di browser / opens the IDE in a browser
  ./mochi-ide --no-window         server saja / server only (http://127.0.0.1:8080/)
  ./mochi-ide --port 8090 --projects ~/proyek
  ./mochi-ide --stop

Tidak perlu Node.js, Java atau npm / No Node.js, Java or npm needed:
  usr/   MochiBerry: mbjs (engine), node (Node layer di atas mbjs), mbjsc, cmochi
  ide/   Mochi IDE: server mbjs + workbench web

Build *-musl: Alpine / musl. Build *-gnu: Debian, Ubuntu, Fedora, Arch, Artix (glibc).
Proyek default / default projects: ~/MochiProjects
EOF

cd "$OUT"
tar czf "$NAME.tar.gz" "$NAME"
echo "$NAME: $(find "$NAME" -type f | wc -l) files, $(du -sh "$NAME.tar.gz" | cut -f1)"
