#!/usr/bin/env bash
# Smoke test of the Node backend terminal API with a real PTY (`script`) on Linux.
# Output can arrive in the response to `send` OR a later `poll`, so both are collected.
set -euo pipefail
PORT=3077
BASE="http://127.0.0.1:$PORT"
MBBIDE_UI=public PORT=$PORT node server/index.js > /tmp/mochi-node.log 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true' EXIT

for _ in $(seq 1 40); do curl -fs "$BASE/api/version" > /dev/null && break; sleep 0.5; done
curl -fs "$BASE/api/version"; echo
curl -fs "$BASE/api/terminal/profiles"; echo

json() { node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d);console.log(j[process.argv[1]]??'')})" "$1"; }

START=$(curl -fs -X POST -H 'content-type: application/json' -d '{"shell":"sh","cols":100,"rows":24}' "$BASE/api/terminal/mbjs/start")
SID=$(printf '%s' "$START" | json sessionId)
echo "session: $SID (pty=$(printf '%s' "$START" | json pty))"
OUT=$(printf '%s' "$START" | json data)

SEND=$(curl -fs -X POST -H 'content-type: application/json' \
  -d "{\"sessionId\":\"$SID\",\"data\":\"echo pty-\$((6*7)); tty\\n\"}" "$BASE/api/terminal/mbjs/send")
OUT+=$(printf '%s' "$SEND" | json data)

for _ in $(seq 1 10); do
  case "$OUT" in *pty-42*) break ;; esac
  POLL=$(curl -fs -X POST -H 'content-type: application/json' -d "{\"sessionId\":\"$SID\",\"waitMs\":500}" "$BASE/api/terminal/mbjs/poll")
  OUT+=$(printf '%s' "$POLL" | json data)
done

printf -- '--- terminal output ---\n%s\n-----------------------\n' "$OUT"
case "$OUT" in
  *pty-42*) echo "OK: shell ran the command" ;;
  *) echo "FAIL: no pty-42 in output"; cat /tmp/mochi-node.log; exit 1 ;;
esac
case "$OUT" in
  */dev/pts/*) echo "OK: real PTY (/dev/pts)" ;;
  *) echo "note: no PTY detected (pipe mode)" ;;
esac

EXEC=$(curl -fs -X POST -H 'content-type: application/json' -d '{"command":"echo exec-ok"}' "$BASE/api/terminal/exec")
printf '%s' "$EXEC" | grep -q exec-ok && echo "OK: /api/terminal/exec"
curl -fs -X POST -H 'content-type: application/json' -d "{\"sessionId\":\"$SID\"}" "$BASE/api/terminal/mbjs/stop" > /dev/null
