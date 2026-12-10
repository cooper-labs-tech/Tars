#!/bin/bash
# Stop hook for Tars (Antigravity CLI, agy): the turn's end.
#
# agy 1.5.27 sends Stop when a turn ends (terminationReason, fullyIdle,
# measured). The turn's answer is not in it: Tars reads it from agy's own
# transcript, in full (services/terminal-answer.ts). This says the turn ended:
# `idle`, as Claude Code's Stop says it.
[ -n "${DOROTHY_AGENT_ID:-}" ] || exit 0
source "$(dirname "${BASH_SOURCE[0]}")/../tars-hook.sh"
# Which CLI posts: agy itself (session-start.sh says why).
TARS_CLI_PID=$(tars_cli_above_shell "$PPID")

INPUT=$(cat)
SESSION_ID=$(echo "$INPUT" | jq -r '.conversationId // empty')

# The Tars that spawned this agent, not whoever happens to own 31415:
# CLAUDE_MGR_API_URL is in the pty environment and follows DOROTHY_API_PORT.
API_URL="${CLAUDE_MGR_API_URL:-http://127.0.0.1:31415}"

echo "[$(date)] AGY STOP hook. AGENT_ID=$DOROTHY_AGENT_ID SESSION_ID=$SESSION_ID" >> "$HOOK_LOG"

curl -s --max-time 3 -X POST "$API_URL/api/hooks/status" -H @<(tars_auth) \
  -H "Content-Type: application/json" \
  -d "{\"agent_id\": \"$DOROTHY_AGENT_ID\", \"hook\": \"Stop\", \"session_id\": \"$SESSION_ID\", \"status\": \"idle\"}" \
  > /dev/null 2>&1

exit 0
