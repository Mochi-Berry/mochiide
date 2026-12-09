#!/usr/bin/env bash
# Prepares the Android build inputs (run on CI from the repository root, Linux runner):
#   1. proot + loader + libtalloc for arm64 from the Termux package repository (GPL-2.0 / LGPL-3.0)
#      -> kmp/androidApp/src/main/jniLibs/arm64-v8a/lib{proot,proot-loader,talloc}.so
#   2. the IDE bundle (public UI + Node backend + production node_modules)
#      -> kmp/androidApp/src/main/assets/mochi-ide.zip
# Packages are resolved from the repository index and verified against its SHA256 sums.
set -euo pipefail

REPO="https://packages.termux.dev/apt/termux-main"
ARCH="aarch64"
JNI="kmp/androidApp/src/main/jniLibs/arm64-v8a"
ASSETS="kmp/androidApp/src/main/assets"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$JNI" "$ASSETS"

curl -fsSL "$REPO/dists/stable/main/binary-$ARCH/Packages" -o "$WORK/Packages"

fetch_pkg() { # name -> extracted dir
  local name="$1" file sha
  file=$(awk -v p="$name" '$1=="Package:"{cur=$2} cur==p && $1=="Filename:"{print $2; exit}' "$WORK/Packages")
  sha=$(awk -v p="$name" '$1=="Package:"{cur=$2} cur==p && $1=="SHA256:"{print $2; exit}' "$WORK/Packages")
  [ -n "$file" ] && [ -n "$sha" ] || { echo "package $name not found" >&2; exit 1; }
  curl -fsSL "$REPO/$file" -o "$WORK/$name.deb"
  echo "$sha  $WORK/$name.deb" | sha256sum -c - >&2
  mkdir -p "$WORK/$name"
  (cd "$WORK/$name" && ar x "../$name.deb" && tar -xf data.tar.*)
  echo "$WORK/$name"
}

PROOT_DIR=$(fetch_pkg proot)
TALLOC_DIR=$(fetch_pkg libtalloc)
PREFIX="data/data/com.termux/files/usr"

install -m 0755 "$PROOT_DIR/$PREFIX/bin/proot" "$JNI/libproot.so"
install -m 0755 "$PROOT_DIR/$PREFIX/libexec/proot/loader" "$JNI/libproot-loader.so"
TALLOC_SO=$(find "$TALLOC_DIR/$PREFIX/lib" -name 'libtalloc.so*' -type f | head -n1)
install -m 0644 "$TALLOC_SO" "$JNI/libtalloc.so"
ls -la "$JNI"

# IDE bundle: same files the desktop Node backend uses, production deps only.
STAGE="$WORK/mochi-ide"
mkdir -p "$STAGE/src/server"
cp -r public server package.json package-lock.json "$STAGE/"
cp src/version.js "$STAGE/src/"
cp src/server/frontendCache.js "$STAGE/src/server/"
(cd "$STAGE" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
(cd "$STAGE" && rm -f "$OLDPWD/$ASSETS/mochi-ide.zip" && zip -qr "$OLDPWD/$ASSETS/mochi-ide.zip" .)
ls -la "$ASSETS"
