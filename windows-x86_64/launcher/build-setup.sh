#!/usr/bin/env bash
# Builds the MBBIDE StarterPack installer (Inno Setup).
#
#   sh windows-x86_64/launcher/build-setup.sh
#
# Requires:
#   - Inno Setup 6.3+ (ISCC.exe). Set ISCC=/path/to/ISCC.exe if not found.
#   - Git Bash (curl + sha256sum) or equivalent.
#   - a JDK 17+ for the Kotlin app (Gradle + jlink). Set JAVA_HOME if it is not found.
#
# The installer ships the Kotlin app (module :server): a GraalVM native-image build
# when one is available (MOCHIIDE_NATIVE_BIN=...), otherwise the server jar plus a
# minimal jlink runtime so no system Java is needed.
#
# The optional WSL1 component needs an x86_64 Alpine minirootfs. Source order:
#   1. MBBIDE_ROOTFS=/path/to/rootfs.tar.gz   (may be built with MochiBerry inside)
#   2. mini-linux/dist/alpine-minirootfs-x86_64.tar.gz
#   3. download the pinned stock Alpine minirootfs (sha256 verified)
#
# Set MBBIDE_REFRESH_ROOTFS=1 to force a fresh download of the pinned rootfs.
#
# Output: windows-x86_64/dist/MBBIDE-Setup-<version>-x64.exe
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
dist="$(cd "$here/.." && pwd)/dist"
bundle="$dist/MochiIDE-win-x64"
rootfs_cache="$dist/mbbide-alpine-rootfs-x86_64.tar.gz"
script="$here/setup.iss"
jar="$repo/server/build/libs/mochi-ide-server.jar"
native_bin="$dist/mochi-ide.exe"

ALPINE_VERSION="3.22.2"
ALPINE_URL="https://dl-cdn.alpinelinux.org/alpine/v3.22/releases/x86_64/alpine-minirootfs-${ALPINE_VERSION}-x86_64.tar.gz"
ALPINE_SHA256="412454ed98025ad9cd910d13f3d448b184e81502baa83180e89f98d0f13674be"

die() { echo "error: $*" >&2; exit 1; }

say() { echo "==> $*"; }

find_java_home() {
  if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/java" ]; then echo "$JAVA_HOME"; return 0; fi
  if command -v java >/dev/null 2>&1; then
    local j; j="$(command -v java)"
    echo "$(cd "$(dirname "$j")/.." && pwd)"; return 0
  fi
  local c
  for c in /c/Program\ Files/Eclipse\ Adoptium/*/ /c/Program\ Files/Java/*/ \
           "$HOME"/.gradle/jdks/*/ /c/Program\ Files/*/jdk*/; do
    if [ -x "$c/bin/java" ]; then echo "${c%/}"; return 0; fi
  done
  return 1
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d' ' -f1
  elif command -v certutil >/dev/null 2>&1; then
    certutil -hashfile "$1" SHA256 | sed -n '2p' | tr -d ' \r'
  else
    return 1
  fi
}

find_iscc() {
  local c
  if [ -n "${ISCC:-}" ] && [ -f "$ISCC" ]; then echo "$ISCC"; return 0; fi
  if command -v iscc >/dev/null 2>&1; then command -v iscc; return 0; fi
  for c in \
    "/c/Program Files (x86)/Inno Setup 6/ISCC.exe" \
    "/c/Program Files/Inno Setup 6/ISCC.exe" \
    "${LOCALAPPDATA:-/nonexistent}/Programs/Inno Setup 6/ISCC.exe"; do
    if [ -f "$c" ]; then echo "$c"; return 0; fi
  done
  return 1
}

# --- version -----------------------------------------------------------------

version="${MBBIDE_VERSION:-}"
if [ -z "$version" ]; then
  version="$(grep -m1 '"version"' "$repo/ide/package.json" |
    sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/')"
fi
[ -n "$version" ] || die "cannot determine version (set MBBIDE_VERSION)"
case "$version" in
  *" "*) die "version must not contain spaces: '$version'" ;;
esac
say "version: $version"

# --- Kotlin app ---------------------------------------------------------------

javahome="$(find_java_home || true)"

CC="${CC:-}"
cc_fallback() {
  if [ -n "$CC" ] && command -v "$CC" >/dev/null 2>&1; then echo "$CC"; return 0; fi
  command -v x86_64-w64-mingw32-gcc 2>/dev/null && return 0
  command -v gcc 2>/dev/null && return 0
  return 1
}

if [ -n "${MOCHIIDE_NATIVE_BIN:-}" ]; then
  [ -f "$MOCHIIDE_NATIVE_BIN" ] || die "MOCHIIDE_NATIVE_BIN not found: $MOCHIIDE_NATIVE_BIN"
  cp "$MOCHIIDE_NATIVE_BIN" "$native_bin"
  say "kotlin app: GraalVM native-image ($MOCHIIDE_NATIVE_BIN)"
elif [ -n "${MOCHIIDE_FORCE_JAR:-}" ] || [ ! -f "$native_bin" ] || [ ! -f "$jar" ] || [ ! -x "$dist/jre/bin/javaw.exe" ]; then
  [ -n "$javahome" ] || die "no JDK found: set JAVA_HOME (needs Gradle + jlink for :server:serverJar)"

  if [ ! -f "$jar" ] || [ -n "${MOCHIIDE_REBUILD_JAR:-}" ] || [ "${MOCHIIDE_REBUILD_JAR:-auto}" = "auto" ]; then
    say "building $jar (gradle :server:serverJar)"
    (
      export JAVA_HOME="$javahome"
      export PATH="$javahome/bin:$PATH"
      cd "$repo" && ./gradlew --no-configuration-cache :shared:jvmTest :server:test :server:serverJar
    )
  fi
  [ -f "$jar" ] || die "server jar missing after build: $jar"

  if [ ! -x "$dist/jre/bin/javaw.exe" ] || [ -n "${MOCHIIDE_REBUILD_JRE:-}" ]; then
    jlink="$javahome/bin/jlink"
    [ -x "$jlink" ] || die "jlink not found in $javahome/bin (install a full JDK)"
    say "building jlink runtime"
    rm -rf "$dist/jre"
    "$jlink" --module-path "$javahome/jmods" --add-modules java.base,jdk.httpserver,java.logging \
      --strip-debug --no-header-files --no-man-pages --compress=2 --output "$dist/jre" 2>/dev/null \
      || die "jlink failed"
    [ -x "$dist/jre/bin/javaw.exe" ] || die "jlink runtime has no javaw.exe"
    jre_size="$(du -sh "$dist/jre" | cut -f1)"
    say "jlink runtime: $jre_size"
  fi

  if [ ! -f "$native_bin" ] || [ -n "${MOCHIIDE_REBUILD_LAUNCHER:-}" ]; then
    ccb="$(cc_fallback || true)"
    [ -n "$ccb" ] || die "no MinGW-w64 gcc found (need it for mochi-ide.exe) - or set MOCHIIDE_NATIVE_BIN"
    say "building mochi-ide.exe launcher ($ccb)"
    "$ccb" -O2 -Wall -municode -mwindows "$here/mochi_kt.c" -o "$native_bin"
    [ -f "$native_bin" ] || die "failed to build $native_bin"
  fi
  say "kotlin app: jar + jlink runtime, launched by mochi-ide.exe"
else
  say "kotlin app: up to date (jar + runtime + launcher)"
fi

# --- bundle ------------------------------------------------------------------

if [ ! -f "$bundle/mbjs/MochiIDE.exe" ] || [ ! -d "$bundle/mbjs/usr/bin" ] ||
   [ ! -f "$bundle/mochi-ide.exe" ] || [ ! -f "$bundle/mochi-ide-server.jar" ] ||
   [ ! -x "$bundle/runtime/bin/javaw.exe" ]; then
  say "bundle missing or stale, running package.sh"
  [ -f "$here/../package.sh" ] || die "package.sh not found"
  (cd "$here/.." && sh package.sh)
fi
[ -f "$bundle/mbjs/MochiIDE.exe" ] || die "missing $bundle/mbjs/MochiIDE.exe (run launcher/build.sh)"
[ -d "$bundle/mbjs/usr/bin" ] || die "missing $bundle/mbjs/usr/bin"
[ -d "$bundle/mbjs/ide/public" ] || die "missing $bundle/mbjs/ide/public"
if [ -f "$bundle/mochi-ide.exe" ]; then
  say "bundle app: native binary"
else
  [ -f "$bundle/mochi-ide-server.jar" ] || die "missing $bundle/mochi-ide-server.jar"
  [ -x "$bundle/runtime/bin/javaw.exe" ] || die "missing $bundle/runtime/bin/javaw.exe"
  say "bundle app: kotlin jar + jlink runtime"
fi

# --- WSL1 rootfs -------------------------------------------------------------

mkdir -p "$dist"
if [ "${MBBIDE_REFRESH_ROOTFS:-0}" = "1" ]; then
  rm -f "$rootfs_cache"
fi

if [ ! -f "$rootfs_cache" ]; then
  if [ -n "${MBBIDE_ROOTFS:-}" ]; then
    [ -f "$MBBIDE_ROOTFS" ] || die "MBBIDE_ROOTFS not found: $MBBIDE_ROOTFS"
    say "rootfs: MBBIDE_ROOTFS"
    cp "$MBBIDE_ROOTFS" "$rootfs_cache"
  elif [ -f "$repo/mini-linux/dist/alpine-minirootfs-x86_64.tar.gz" ]; then
    say "rootfs: mini-linux/dist"
    cp "$repo/mini-linux/dist/alpine-minirootfs-x86_64.tar.gz" "$rootfs_cache"
  else
    tmp="$rootfs_cache.download"
    rm -f "$tmp"
    say "rootfs: downloading Alpine $ALPINE_VERSION x86_64 minirootfs"
    curl -fL --retry 3 --retry-delay 2 -o "$tmp" "$ALPINE_URL" ||
      die "download failed: $ALPINE_URL"
    actual="$(sha256_file "$tmp" || true)"
    if [ -z "$actual" ]; then
      die "no sha256 tool available; cannot verify $tmp"
    fi
    [ "$actual" = "$ALPINE_SHA256" ] ||
      die "sha256 mismatch for $tmp (got $actual, want $ALPINE_SHA256)"
    mv "$tmp" "$rootfs_cache"
  fi
else
  say "rootfs: using cached $rootfs_cache"
fi
[ -s "$rootfs_cache" ] || die "rootfs is empty: $rootfs_cache"
say "rootfs size: $(wc -c < "$rootfs_cache") bytes"
if command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1; then
  say "rootfs sha256: $(sha256_file "$rootfs_cache" || echo unknown)"
fi

# --- compile -----------------------------------------------------------------

iscc="$(find_iscc || true)"
if [ -z "$iscc" ]; then
  cat >&2 <<'EOF'
error: ISCC.exe (Inno Setup 6.3+) not found.

Install Inno Setup from https://jrsoftware.org/isdl.php and rerun, or point
the script at the compiler:

  ISCC="/c/Program Files (x86)/Inno Setup 6/ISCC.exe" sh windows-x86_64/launcher/build-setup.sh
EOF
  exit 1
fi
say "iscc: $iscc"

MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' "$iscc" \
  "/Qp" \
  "/DAppVersion=$version" \
  "/DBundleDir=$(cygpath -w "$bundle")" \
  "/DRootfsFile=$(cygpath -w "$rootfs_cache")" \
  "/DOutputDir=$(cygpath -w "$dist")" \
  ${MOCHIIDE_NATIVE_BIN:+"/DNativeMode=1"} \
  "$(cygpath -w "$script")"

out="$dist/MBBIDE-Setup-${version}-x64.exe"
[ -f "$out" ] || die "ISCC finished but $out is missing"
say "done: $out"
say "size: $(wc -c < "$out") bytes"
