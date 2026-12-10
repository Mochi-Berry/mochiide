#!/bin/sh
# CI: build MochiBerry + its Node layer into <out>, and on failure publish the compiler/patch
# errors as a GitHub annotation (job logs need admin rights; annotations are public).
#
#   sh ide/scripts/ci/mochiberry-build.sh <target-name> <out-dir>
# Run from the workspace that holds ide/, libmochiberry/ and cmochicode/.
set -u
TARGET=$1
OUT=$2
LOG=build-$TARGET.log
status=0
{ sh ide/mochiberry/build.sh libmochiberry cmochicode "$OUT" && sh ide/mochiberry/install-node-layer.sh "$OUT"; } > "$LOG" 2>&1 || status=$?
cat "$LOG"
if [ "$status" != 0 ]; then
  msg=$(grep -E '\[!\]|error:|error [A-Z]|undefined reference|undefined symbol|not found|No such file|cannot find' "$LOG" | head -15)
  [ -n "$msg" ] || msg=$(tail -15 "$LOG")
  # %, CR and LF must be escaped in workflow commands
  msg=$(printf '%s' "$msg" | sed -e 's/%/%25/g' | tr -d '\r' | awk 'BEGIN{ORS="%0A"} {print}')
  echo "::error title=MochiBerry $TARGET failed::$msg"
  exit "$status"
fi
