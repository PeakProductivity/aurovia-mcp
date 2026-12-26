#!/usr/bin/env bash
# Launcher for the Aurovia worklog heartbeat. Forwards the hook's stdin JSON to
# the Node script and always succeeds, so a missing node / failed POST can never
# block or fail a Claude Code tool call.
node "$HOME/.claude/hooks/aurovia-worklog.mjs" 2>/dev/null
exit 0
