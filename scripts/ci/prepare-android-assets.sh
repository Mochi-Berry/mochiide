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
PREFIX="data/data/com.termux/files/usr"

install -m 0755 "$PROOT_DIR/$PREFIX/bin/proot" "$JNI/libproot.so"
install -m 0755 "$PROOT_DIR/$PREFIX/libexec/proot/loader" "$JNI/libproot-loader.so"

# Every shared library proot depends on (libtalloc, libandroid-shmem, ...), taken from the
# package's Depends field so a new Termux proot build cannot silently add a missing library.
# APKs only ship lib*.so, so versioned names are flattened: libtalloc.so.2 -> libtalloc.so;
# the app links each SONAME back into files/lib at boot (LD_LIBRARY_PATH).
DEPS=$(awk '$1=="Package:"{cur=$2} cur=="proot" && $1=="Depends:"{sub(/^Depends: */,""); print; exit}' "$WORK/Packages" \
  | tr ',' '\n' | sed 's/[(|].*//; s/ //g' | grep -v '^$' || true)
echo "proot depends: $DEPS"
for dep in $DEPS; do
  DIR=$(fetch_pkg "$dep")
  [ -d "$DIR/$PREFIX/lib" ] || continue
  for so in $(find "$DIR/$PREFIX/lib" -maxdepth 1 -name 'lib*.so*' \( -type f -o -type l \)); do
    base=$(basename "$so"); flat="${base%%.so*}.so"
    [ -f "$JNI/$flat" ] || install -m 0644 "$(readlink -f "$so")" "$JNI/$flat"
  done
done

# Fail the build if proot needs a library that is neither bundled nor part of Android itself.
SYSTEM_LIBS=" libc.so libdl.so libm.so liblog.so "
missing=""
for bin in "$JNI/libproot.so" "$JNI"/lib*.so; do
  case "$(basename "$bin")" in libmochirootfs.so|libproot-loader.so) continue ;; esac
  for need in $(readelf -d "$bin" | awk '/NEEDED/{gsub(/[\[\]]/,"",$5); print $5}'); do
    flat="${need%%.so*}.so"
    case "$SYSTEM_LIBS" in *" $need "*) continue ;; esac
    [ -f "$JNI/$flat" ] || missing="$missing $need(by $(basename "$bin"))"
  done
done
[ -z "$missing" ] || { echo "::error::proot needs unbundled libraries:$missing"; exit 1; }

# "<file in nativeLibraryDir> <SONAME>" for every bundled library; the app symlinks each SONAME.
: > "$ASSETS/proot-libs.txt"
for so in "$JNI"/lib*.so; do
  case "$(basename "$so")" in libproot.so|libproot-loader.so|libmochirootfs.so) continue ;; esac
  soname=$(readelf -d "$so" | awk '/SONAME/{gsub(/[\[\]]/,"",$5); print $5}')
  echo "$(basename "$so") ${soname:-$(basename "$so")}" >> "$ASSETS/proot-libs.txt"
done
cat "$ASSETS/proot-libs.txt"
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
