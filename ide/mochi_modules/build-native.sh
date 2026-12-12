#!/bin/sh
# Build the IDE's native MochiBerry modules for the current POSIX host (Linux/Alpine, macOS).
#
#   sh mochi_modules/build-native.sh [ide-root] [mochiberry-include-dir]
#
# Output (picked up by mochinode's loadNative and by mbjsReplService.js):
#   mochi_modules/mochinode_net/lib/mochinode_net_<arch>.so   TCP/HTTP sockets
#   mochi_modules/mochiossil/lib/mochiossil_<arch>.so         crypto (OpenSSL EVP; needs libcrypto)
#   mochi_modules/napi/lib/mochinapi_<arch>.so                Node-API shim (loads .node addons)
#   src/native/mochiproc.so                                   terminal (forkpty)
# Modules do not link the engine: MBJS_* resolve from the host mbjs at load time
# (mbjs_runtime.h); the napi shim links libmbjs.so when it is available.
set -e
IDE=${1:-$(cd "$(dirname "$0")/.." && pwd)}
MBINC=${2:-${MBJS_INCLUDE:-/usr/include/mochiberry}}
CC=${CC:-cc}
ARCH=$(uname -m)
case "$ARCH" in arm64) ARCH=aarch64 ;; amd64) ARCH=x86_64 ;; esac
EXT=so
LIBEXT=so
SHARED="-shared -fPIC"
# EXT stays "so" on macOS: mbjs import()s only files ending in its native suffix (".so" on POSIX)
if [ "$(uname -s)" = "Darwin" ]; then LIBEXT=dylib; SHARED="-dynamiclib -undefined dynamic_lookup"; fi
CFLAGS="${CFLAGS:--O2} -std=gnu11 -D_GNU_SOURCE -w"
M="$IDE/mochi_modules"
ok=0; fail=0

build() { # name out src... -- extra flags
  name=$1; out=$2; shift 2
  mkdir -p "$(dirname "$out")"
  if $CC $SHARED $CFLAGS -o "$out" "$@"; then
    echo "[ok] $name -> ${out#$IDE/}"; ok=$((ok + 1))
  else
    echo "[!!] $name failed"; fail=$((fail + 1))
  fi
}

build mochinode_net "$M/mochinode_net/lib/mochinode_net_$ARCH.$EXT" \
  "$M/mochinode_net/src/mochinode_net.c" -I "$M/mochinode_net/include" -I "$MBINC"

# mochichromium_cdp — Chromium CDP connector (WebSocket + CDP over C99) with a
# selective C++ bridge baked in. Core is pure C99 (base + ws); the bindings
# (mochichromium.c) additionally call the extern "C" ABI in
# mochichromium_cxxabi.cc, so the bridge translation unit is linked into the
# SAME module — one .dll/.so to load. No engine link. Sockets are in libc on
# POSIX; the Windows .dll path adds -lws2_32 for Winsock2.
#
# The bridge has two builds (see mochichromium_cxxabi.cc):
#   MCR_HAVE_CHROMIUM=1 + CHROMIUM_INCLUDE  -> wraps real Chromium C++ classes
#                                              (needs CXX + Chromium headers).
#   default                                 -> pure-C99 fallbacks, identical
#                                              semantics; always builds.
if [ -n "$MCR_HAVE_CHROMIUM" ] && [ -n "$CHROMIUM_INCLUDE" ]; then
  CXX=${CXX:-c++}
  MCR_CXXFLAGS="-DMCR_HAVE_CHROMIUM=1 -I$CHROMIUM_INCLUDE"
else
  CXX=${CXX:-c++}
  MCR_CXXFLAGS=""
fi

# Compile the C++ bridge TU and the C99 TUs to objects, then link them with the
# C++ driver ($CXX = g++/clang++) so libstdc++/libc++ (std::pow, std::lround in
# the bridge fallback) is pulled in. The bridge's symbols are extern "C", so the
# C99 objects link against it with no mangling. On Windows, MBJS_* stay
# unresolved on purpose — the host EXE exports them and the loader binds them
# (mbjs_runtime.h); -Wl,--unresolved-symbols=ignore-all is only needed there.
mkdir -p "$M/mochichromium/lib"
MCR_OBJDIR="$M/mochichromium/lib/.obj_$ARCH"
mkdir -p "$MCR_OBJDIR"
mcr_ok=1
for c in "$M/mochichromium/src/mochichromium_base.c" \
         "$M/mochichromium/src/mochichromium_ws.c" \
         "$M/mochichromium/src/mochichromium.c"; do
  $CC $CFLAGS -fPIC -c "$c" -I "$M/mochichromium/src" -I "$M/mochichromium/include" -I "$MBINC" \
      -o "$MCR_OBJDIR/$(basename "$c" .c).o" || mcr_ok=0
done
$CXX -O2 -std=gnu++17 -fno-rtti -fPIC -w $MCR_CXXFLAGS \
     -I "$M/mochichromium/include" \
     -c "$M/mochichromium/src/mochichromium_cxxabi.cc" -o "$MCR_OBJDIR/cxxabi.o" || mcr_ok=0
if [ "$mcr_ok" = 1 ]; then
  MCR_LDFLAGS=""
  MCR_MODDEF=""
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*) EXT=dll; SHARED="-shared"; MCR_LDFLAGS="-Wl,--unresolved-symbols=ignore-all -lws2_32"; MCR_MODDEF="-DMBJS_NG_MODULE_BUILD" ;;
  esac
  if $CXX $SHARED -O2 $MCR_MODDEF -o "$M/mochichromium/lib/mochichromium_cdp_$ARCH.$EXT" \
       "$MCR_OBJDIR"/*.o $MCR_LDFLAGS; then
    echo "[ok] mochichromium_cdp -> lib/mochichromium_cdp_$ARCH.$EXT"; ok=$((ok + 1))
  else
    echo "[!!] mochichromium_cdp failed"; fail=$((fail + 1))
  fi
else
  echo "[!!] mochichromium_cdp failed to compile"; fail=$((fail + 1))
fi
rm -rf "$MCR_OBJDIR"

if [ -n "$OPENSSL_PREFIX" ]; then OSSL="-I$OPENSSL_PREFIX/include -L$OPENSSL_PREFIX/lib"; else OSSL=""; fi
build mochiossil "$M/mochiossil/lib/mochiossil_$ARCH.$EXT" \
  "$M/mochiossil/src/mochiossil.c" -I "$M/mochiossil/include" -I "$MBINC" $OSSL -lcrypto

if [ -f "$M/napi/src/mochinapi.c" ]; then
  NAPI_LINK=""
  for d in "$MBJS_LIBDIR" /usr/lib "$(dirname "$MBINC")/../lib"; do
    [ -n "$d" ] && [ -f "$d/libmbjs.$LIBEXT" ] && { NAPI_LINK="-L$d -lmbjs"; break; }
  done
  build mochinapi "$M/napi/lib/mochinapi_$ARCH.$EXT" \
    "$M/napi/src/mochinapi.c" -I "$M/napi/include" -I "$MBINC" $NAPI_LINK -ldl -lpthread
fi

# forkpty lives in libutil on older glibc, in libc on musl, glibc >= 2.34 and macOS
UTIL=""
if [ "$EXT" = so ] && echo 'int main(void){return 0;}' | $CC -x c -o /dev/null - -lutil 2>/dev/null; then UTIL=-lutil; fi
build mochiproc "$IDE/src/native/mochiproc.$EXT" \
  "$IDE/src/native/posix/mochiproc_posix.c" -I "$M/mochinode_net/include" -I "$MBINC" $UTIL

[ "$(uname -s)" = "Darwin" ] || strip --strip-unneeded "$M"/*/lib/*_"$ARCH".$EXT "$IDE/src/native/mochiproc.$EXT" 2>/dev/null || true
echo "native modules: $ok built, $fail failed"
[ "$fail" = 0 ]
