#!/bin/sh
# build.sh — build libmochichromium (and the smoke test) for this host.
#
#   sh build.sh [--tests] [CC]
#
# Produces:
#   build/libmochichromium.so | .dylib | .dll
#   build/mc_smoke            (when --tests)
#
# The library is pure C99 on the public side. The single C++ connector
# (mc_connector.cc) is NOT compiled here — it is only needed for the
# MC_BACKEND_INPROC embedder. The default MC_BACKEND_PIPE backend needs
# nothing but libc + a Chromium binary at runtime, so this builds with a
# plain C compiler and no external dependencies.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
OS=$(uname -s)
ARCH=$(uname -m)
case "$ARCH" in arm64) ARCH=aarch64 ;; amd64|x64) ARCH=x86_64 ;; esac

# Pick a compiler: explicit $2 > $CC > first of clang/gcc/cc on PATH.
pick_cc() {
  if [ -n "${2:-}" ]; then echo "$2"; return; fi
  if [ -n "${CC:-}" ]; then echo "$CC"; return; fi
  for c in clang gcc cc; do
    if command -v "$c" >/dev/null 2>&1; then echo "$c"; return; fi
  done
  echo ""
}
CC=$(pick_cc "$@")
if [ -z "$CC" ]; then
  echo "no C compiler found (tried clang, gcc, cc)" >&2
  exit 1
fi
case "$OS" in
  Linux*)  OSID=linux;  SHARED_FLAGS="-shared -fPIC"; OUT=libmochichromium.so ;;
  Darwin*) OSID=macos;  SHARED_FLAGS="-shared -fPIC"; OUT=libmochichromium.dylib ;;
  MINGW*|MSYS*|CYGWIN*) OSID=windows; SHARED_FLAGS="-shared"; OUT=libmochichromium.dll ;;
  *) echo "unsupported host $OS" >&2; exit 1 ;;
esac

RUNTESTS=no
[ "${1:-}" = "--tests" ] && RUNTESTS=yes

BUILD="$HERE/build"
mkdir -p "$BUILD"

SRC_CORE="$HERE/src/mc_cdp.c $HERE/src/mc_core.c $HERE/src/mc_inspector.c $HERE/src/mc_window.c $HERE/src/mc_dynalib.c"

CFLAGS="-std=c99 -O2 -Wall -Wextra -I$HERE/include -I$HERE/src -DMOCHICHROMIUM_BUILD"
# Windows needs the socket lib + a defined export of mochichromium_module.
LDFLAGS=""
[ "$OSID" = windows ] && LDFLAGS="-lws2_32"

echo "[i] host $OSID-$ARCH, $($CC --version 2>/dev/null | head -1)"
echo "[i] compiling $OUT"
# shellcheck disable=SC2086
$CC $CFLAGS $SHARED_FLAGS -o "$BUILD/$OUT" $SRC_CORE $LDFLAGS

if [ "$RUNTESTS" = yes ]; then
  echo "[i] building smoke test"
  # shellcheck disable=SC2086
  $CC $CFLAGS -o "$BUILD/mc_smoke" "$HERE/tests/smoke.c" \
      -L"$BUILD" -lmochichromium $LDFLAGS
  echo "[i] smoke test built at build/mc_smoke"
fi

echo "[i] done -> $BUILD/$OUT"