#!/usr/bin/env bash
# Launcher for the Aurovia user-engaged-time heartbeat. This fires on EVERY
# prompt submission (critical path), so it must add ZERO latency: capture the
# hook's stdin JSON to a temp file, then run the POST fully detached and return
# immediately. Always exits 0 so it can never block or fail a prompt.
TMP="$(mktemp 2>/dev/null || echo "${TMPDIR:-/tmp}/aurovia-uf-$$.json")"
cat > "$TMP"
nohup bash -c 'node "$HOME/.claude/hooks/aurovia-userfocus.mjs" < "'"$TMP"'" >/dev/null 2>&1; rm -f "'"$TMP"'"' >/dev/null 2>&1 &
exit 0
