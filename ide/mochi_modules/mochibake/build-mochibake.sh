#!/bin/sh
# build-mochibake.sh — compile mochibake (WebView2 host), MinGW g++.
#
# "No big DLL": unlike the CEF embedder (which ships a ~160MB libcef.dll), this
# app drives Microsoft WebView2 whose engine is the Edge Chromium runtime
# ALREADY installed on Windows. We link the WebView2 loader STATICALLY
# (WebView2LoaderStatic.lib) so the .exe needs NO WebView2Loader.dll either —
# the only non-system dependency left is the tiny MinGW thread runtime.
#
# WHY THE SHIM TUs
#   WebView2LoaderStatic.lib is built with MSVC + libc++. Under MinGW it
#   references MSVC-mangled C++ runtime symbols (operator new/delete, nothrow,
#   libc++ verbose abort) plus /GS cookie and thread-safe-static hooks. We
#   provide them in msvc_shim.c (plain C) + msvc_alias.s (mangled aliases), so
#   the static loader links without shipping its DLL.
#
# WHY --allow-multiple-definition
#   WebView2.h defines every IID with __declspec(selectany); the static loader
#   also defines them. The values are identical, so letting the linker pick one
#   is safe and avoids per-symbol duplication juggling.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
CXX=${CXX:-g++}
CC=${CC:-gcc}
OUT="$HERE/bin"
OBJ="${MCR_OBJDIR:-${TEMP:-/tmp}/mochibake_obj}"
rm -rf "$OBJ"; mkdir -p "$OUT" "$OBJ"

INC="-I $HERE/sdk/include"
LIB="$HERE/sdk/lib/x64/WebView2LoaderStatic.lib"

echo "[1/4] compile app + MSVC shims"
$CXX -std=gnu++17 -O2 -w $INC -c "$HERE/src/mochibake.cc"   -o "$OBJ/mochibake.o"
$CC        -O2 -w      -c "$HERE/src/msvc_shim.c"           -o "$OBJ/msvc_shim.o"
$CC                    -c "$HERE/src/msvc_alias.s"          -o "$OBJ/msvc_alias.o"

echo "[2/4] link (fully static: WebView2 loader + gcc/stdc++/mcfgthread -> no DLLs)"
# -static makes gcc link its own runtime (libgcc, libstdc++, and the forced
# -lmcfgthread) statically, so the exe imports only OS DLLs — nothing to ship.
$CXX -O2 -municode -static -static-libgcc -static-libstdc++ \
  -Wl,--allow-multiple-definition \
  -o "$OUT/mochibake.exe" \
  "$OBJ/mochibake.o" "$OBJ/msvc_shim.o" "$OBJ/msvc_alias.o" "$LIB" \
  -luuid -lole32 -loleaut32 -lshlwapi -luser32 -lgdi32 -ladvapi32 \
  -Wl,-subsystem,windows
echo "[ok] $OUT/mochibake.exe"

echo "[3/4] (no runtime DLL to stage — fully static apart from OS DLLs)"
rm -f "$OUT/libmcfgthread-2.dll" 2>/dev/null || true

echo "[4/4] stage sample web app (optional; exe embeds a fallback page)"
[ -d "$HERE/web" ] && { rm -rf "$OUT/web"; cp -rf "$HERE/web" "$OUT/web"; }
echo "[ok] done — run $OUT/mochibake.exe"
