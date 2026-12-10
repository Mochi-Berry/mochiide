#!/bin/sh
# Build MochiBerry (mbjs, mbjsc, libmbjs) and cmochicode (cmochi + its native module) for the
# host this runs on: Linux (glibc or musl), macOS, or Windows (MSYS2 / MinGW-w64).
#
#   sh ide/mochiberry/build.sh <libmochiberry-checkout> <cmochicode-checkout> <out-dir>
#
# The public libmochiberry tree (pinned in PINS) lacks four engine sources and a few local
# commits; overlay/ and patches/ add them, so CI builds exactly what is built by hand.
#
# Output, an FHS-style prefix:
#   <out>/usr/bin/       mbjs mbjsc cmochi                  (.exe on Windows)
#   <out>/usr/lib/       libmbjs.so|.dylib  cmochicode_<arch>.so|.dylib|.dll
#   <out>/usr/lib64      -> lib (Linux)
#   <out>/usr/include/mochiberry/   engine + native-module headers
#   <out>/usr/share/mochiberry/VERSION
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ENGINE=$(cd "$1" && pwd)
CMOCHI=$(cd "$2" && pwd)
mkdir -p "$3"
OUT=$(cd "$3" && pwd)/usr
WORK=${WORK:-$(mktemp -d 2>/dev/null || echo "${TMPDIR:-/tmp}/mbbuild.$$")}
mkdir -p "$WORK"
JOBS=${JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 2)}

case "$(uname -s)" in
  Linux*) OS=linux ;;
  Darwin*) OS=macos ;;
  MINGW*|MSYS*|CYGWIN*) OS=windows ;;
  *) echo "unsupported host $(uname -s)"; exit 1 ;;
esac
ARCH=$(uname -m)
case "$ARCH" in arm64) ARCH=aarch64 ;; amd64|x64) ARCH=x86_64 ;; esac
CC=${CC:-$( [ "$OS" = macos ] && echo clang || echo gcc )}
LIBC=""
[ "$OS" = linux ] && { if ldd --version 2>&1 | grep -qi musl; then LIBC=musl; else LIBC=gnu; fi; }
echo "[i] host $OS-$ARCH${LIBC:+-$LIBC}, $($CC --version | head -1)"

# ---- sources: pinned tree + overlay + patches, in a scratch copy (never the checkout) ----
SRC=$WORK/engine
mkdir -p "$SRC"
(cd "$ENGINE" && tar cf - --exclude=.git .) | (cd "$SRC" && tar xf -)
cp "$HERE"/overlay/*.c "$SRC"/
for p in "$HERE"/patches/*.patch; do
  [ -f "$p" ] || continue
  # git apply first: GNU patch on MSYS rejects hunks over "different line endings"
  if command -v git >/dev/null 2>&1 && (cd "$SRC" && git apply --check -p1 "$p" 2>/dev/null); then
    (cd "$SRC" && git apply -p1 "$p") && echo "[i] applied $(basename "$p")"
  elif command -v git >/dev/null 2>&1 && (cd "$SRC" && git apply --check -R -p1 "$p" 2>/dev/null); then
    echo "[i] $(basename "$p") already in the tree"
  elif command -v git >/dev/null 2>&1 && (cd "$SRC" && git apply --check --ignore-whitespace -p1 "$p" 2>/dev/null); then
    # a checkout that converted newlines (CRLF vs LF in context lines)
    (cd "$SRC" && git apply --ignore-whitespace -p1 "$p") && echo "[i] applied $(basename "$p") (ignoring newline style)"
  elif (cd "$SRC" && patch -p1 --dry-run -s < "$p" >/dev/null 2>&1); then
    (cd "$SRC" && patch -p1 -s < "$p") && echo "[i] applied $(basename "$p")"
  elif (cd "$SRC" && patch -p1 -R --dry-run -s < "$p" >/dev/null 2>&1); then
    echo "[i] $(basename "$p") already in the tree"
  else
    echo "[!] $(basename "$p") does not apply"; exit 1
  fi
done
VER=$(awk '/MOCHIBERRY_VERSION_MAJOR /{a=$3}/MOCHIBERRY_VERSION_MINOR /{b=$3}/MOCHIBERRY_VERSION_PATCH /{c=$3}/MOCHIBERRY_VERSION_SUFFIX /{gsub(/"/,"",$3);s=$3}END{print a"."b"."c s}' "$SRC/mbjs-version.h")
echo "[i] mochiberry $VER"

rm -rf "$OUT" && mkdir -p "$OUT/bin" "$OUT/lib" "$OUT/include/mochiberry" "$OUT/share/mochiberry"
OBJ=$WORK/obj && mkdir -p "$OBJ"
CF="-O2 -g0 -std=gnu11 -D_GNU_SOURCE -I. -w"
[ "$OS" = windows ] || CF="$CF -fPIC -D_S_IFREG=S_IFREG -D_S_IFDIR=S_IFDIR -D_S_IFMT=S_IFMT"
ENGINE_TU="dtoa libregexp libunicode mbjs mbjs-libc mbjs-noderesolve mbjs-mem mbjs-superset mbjs-jit mbjs-turboj mbjs-llvm mbjs-opt mbts"

# ---- compile (JOBS at a time) ----
cd "$SRC"
n=0
for f in $ENGINE_TU mbjs-cli mbjs-repl gen/standalone; do
  [ -f "$f.c" ] || { echo "[!] missing $f.c"; exit 1; }
  $CC $CF -c "$f.c" -o "$OBJ/$(basename "$f").o" &
  n=$((n + 1)); [ $((n % JOBS)) -eq 0 ] && wait
done
wait
for f in $ENGINE_TU mbjs-cli mbjs-repl standalone; do [ -f "$OBJ/$f.o" ] || { echo "[!] $f.o failed"; exit 1; }; done
EOBJS=""; for f in $ENGINE_TU; do EOBJS="$EOBJS $OBJ/$f.o"; done
CLI="$OBJ/mbjs-cli.o $OBJ/mbjs-repl.o $OBJ/standalone.o"
MBJSC_SRC="mbjsc.c $(ls mbjsc-*.c 2>/dev/null | tr '\n' ' ')"

# ---- link ----
case "$OS" in
  linux)
    # engine as a shared library: native modules resolve MBJS_* from it via dlsym(RTLD_DEFAULT)
    $CC -shared -o "$OUT/lib/libmbjs.so" -Wl,-soname,libmbjs.so $EOBJS -lm -lpthread -ldl
    RP='-Wl,-rpath,$ORIGIN/../lib'
    $CC -o "$OUT/bin/mbjs" $CLI -L"$OUT/lib" -lmbjs $RP -Wl,--export-dynamic -lm -lpthread -ldl
    $CC $CF -o "$OUT/bin/mbjsc" $MBJSC_SRC -L"$OUT/lib" -lmbjs $RP -Wl,--export-dynamic -lm -lpthread -ldl
    SOEXT=so; MODFLAGS="-shared -fPIC"; MODLIBS="-lm -ldl" ;;
  macos)
    $CC -dynamiclib -o "$OUT/lib/libmbjs.dylib" -install_name @rpath/libmbjs.dylib $EOBJS -lm -lpthread
    RP='-Wl,-rpath,@loader_path/../lib'
    $CC -o "$OUT/bin/mbjs" $CLI -L"$OUT/lib" -lmbjs $RP -lm -lpthread
    $CC $CF -o "$OUT/bin/mbjsc" $MBJSC_SRC -L"$OUT/lib" -lmbjs $RP -lm -lpthread
    SOEXT=dylib; MODFLAGS="-dynamiclib -undefined dynamic_lookup"; MODLIBS="-lm" ;;
  windows)
    # Windows native modules find MBJS_* in the host EXE (GetModuleHandle(NULL)), so the
    # engine is linked statically and every symbol is exported from mbjs.exe.
    ar rcs "$OUT/lib/libmbjs.a" $EOBJS
    $CC -o "$OUT/bin/mbjs.exe" $CLI "$OUT/lib/libmbjs.a" -lm -lpthread -Wl,--export-all-symbols -static-libgcc
    $CC $CF -o "$OUT/bin/mbjsc.exe" $MBJSC_SRC "$OUT/lib/libmbjs.a" -lm -lpthread -Wl,--export-all-symbols -static-libgcc
    SOEXT=dll; MODFLAGS="-shared"; MODLIBS="-lm" ;;
esac
echo "[ok] mbjs, mbjsc"

# ---- cmochicode: the JS->C compiler and its MochiBerry native module ----
cd "$CMOCHI"
CSRC=$(make -s --no-print-directory --eval='print-csrc: ; @echo $(CSRC)' print-csrc 2>/dev/null || true)
[ -n "$CSRC" ] || CSRC=$(ls ccompiler/*.c | tr '\n' ' ')
EXE=""; [ "$OS" = windows ] && EXE=.exe
# cmochicode uses GCC nested functions, which clang rejects: on macOS use Homebrew's gcc-NN
CMCC=${CMOCHI_CC:-$CC}
if [ "$OS" = macos ] && [ -z "${CMOCHI_CC:-}" ]; then
  CMCC=""
  for v in 16 15 14 13 12; do command -v gcc-$v >/dev/null 2>&1 && { CMCC=gcc-$v; break; }; done
  [ -n "$CMCC" ] || echo "[!] no Homebrew gcc-NN: cmochi needs GCC (nested functions); skipping cmochi"
fi
if [ -n "$CMCC" ]; then
  $CMCC -std=c99 -O2 -w -D_GNU_SOURCE -I ccompiler -I runtime -o "$OUT/bin/cmochi$EXE" $CSRC -lm
  echo "[ok] cmochi ($CMCC)"
fi
if [ -n "$CMCC" ] && [ -f mochi_modules/src/cmochicode.c ]; then
  # the module does not link the engine (one engine per process): MBJS_* come from the host
  RTINC="$HERE/posix-include"; PRE="-include dlfcn.h"
  [ "$OS" = windows ] && { RTINC=mochi_modules/include; PRE=""; }
  if $CMCC $MODFLAGS -O2 -w -D_GNU_SOURCE $PRE \
      -I "$RTINC" -I "$SRC" -I mochi_modules/include -I ccompiler -I runtime \
      -o "$OUT/lib/cmochicode_$ARCH.$SOEXT" mochi_modules/src/cmochicode.c $(echo $CSRC | sed 's#ccompiler/main.c##') $MODLIBS; then
    echo "[ok] cmochicode_$ARCH.$SOEXT"
  else
    echo "[!] cmochicode_$ARCH.$SOEXT failed (cmochi itself is fine)"
  fi
fi

# ---- headers, lib64 mirror, strip, version ----
for h in mbjs.h mbjs-libc.h mbjs-version.h mbjs-atom.h mbjs-opcode.h mbjs-c-atomics.h; do
  [ -f "$SRC/$h" ] && cp "$SRC/$h" "$OUT/include/mochiberry/"
done
cp "$CMOCHI"/mochi_modules/include/*.h "$OUT/include/mochiberry/" 2>/dev/null || true
cp "$HERE/posix-include/mbjs_runtime.h" "$OUT/include/mochiberry/mbjs_runtime.h"
case "$OS" in
  linux) strip "$OUT"/bin/* "$OUT"/lib/*.so 2>/dev/null || true
         mkdir -p "$OUT/lib64"; for l in "$OUT"/lib/*.so; do ln -sf "../lib/$(basename "$l")" "$OUT/lib64/$(basename "$l")"; done ;;
  macos) strip -x "$OUT"/bin/* 2>/dev/null || true ;;
  windows) strip "$OUT"/bin/*.exe 2>/dev/null || true ;;
esac
TARGET="$OS-$ARCH${LIBC:+-$LIBC}"
echo "mochiberry $VER $TARGET $(date -u +%Y-%m-%dT%H:%MZ)" > "$OUT/share/mochiberry/VERSION"
echo "$TARGET" > "$OUT/share/mochiberry/TARGET"

# ---- smoke test ----
"$OUT/bin/mbjs$EXE" -e 'console.log("mbjs ok", 6 * 7)' 2>&1 | grep -v -i polyfill
ls -la "$OUT/bin" "$OUT/lib"
[ "${KEEP_WORK:-0}" = 1 ] || rm -rf "$WORK"
