#!/usr/bin/env bash
# Builds the native Windows launcher (MochiIDE.exe) with MinGW-w64.
#
#   x86_64-w64-mingw32-gcc -O2 -municode -mwindows ...
#
# The launcher is a thin wrapper around the MochiBerry runtime: no Kotlin, no JVM.
# Result: windows-x86_64/MochiIDE.exe
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out="$(dirname "$here")/MochiIDE.exe"

CC="${CC:-x86_64-w64-mingw32-gcc}"
WINDRES="${WINDRES:-x86_64-w64-mingw32-windres}"

if ! command -v "$CC" >/dev/null 2>&1; then
  echo "error: $CC not found (install MinGW-w64)" >&2
  exit 1
fi

echo "==> resource"
"$WINDRES" -I "$here" "$here/mochi_ide.rc" -O coff -o "$here/mochi_ide.res.o"

echo "==> compile"
"$CC" -O2 -Wall -municode -mwindows \
  "$here/mochi_ide.c" "$here/mochi_ide.res.o" \
  -o "$out" \
  -lwinhttp -lole32 -lshell32 -lshlwapi -luuid

echo "==> $out"
ls -la "$out"
