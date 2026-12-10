#!/bin/bash
# PreInvocation hook for Tars (Antigravity CLI, agy): a turn begins, with its prompt.
#
# agy 1.5.27 sends PreInvocation before each call of its model; the first of a
# turn has invocationNum 0, back to 0 at every turn (measured), and carries the
# prompt as lastUserInput. agy has no event of its own for a prompt sent, so
# this one speaks for the first call only, as UserPromptSubmit does for Claude
# Code: the post that opens the turn in Tars's ledger.
[ -n "${DOROTHY_AGENT_ID:-}" ] || exit 0
source "$(dirname "${BASH_SOURCE[0]}")/../tars-hook.sh"
# Which CLI posts: agy itself (session-start.sh says why).
TARS_CLI_PID=$(tars_cli_above_shell "$PPID")

INPUT=$(cat)
[ "$(echo "$INPUT" | jq -r '.invocationNum // 0')" = "0" ] || exit 0
SESSION_ID=$(echo "$INPUT" | jq -r '.conversationId // empty')
PROMPT=$(echo "$INPUT" | jq -r '.lastUserInput // empty')

# The Tars that spawned this agent, not whoever happens to own 31415:
# CLAUDE_MGR_API_URL is in the pty environment and follows DOROTHY_API_PORT.
API_URL="${CLAUDE_MGR_API_URL:-http://127.0.0.1:31415}"

echo "[$(date)] AGY TURN_START hook. AGENT_ID=$DOROTHY_AGENT_ID SESSION_ID=$SESSION_ID" >> "$HOOK_LOG"

curl -s --max-time 3 -X POST "$API_URL/api/hooks/status" -H @<(tars_auth) \
  -H "Content-Type: application/json" \
  -d "{\"agent_id\": \"$DOROTHY_AGENT_ID\", \"session_id\": \"$SESSION_ID\", \"status\": \"running\", \"event\": \"UserPromptSubmit\", \"hook\": \"UserPromptSubmit\", \"current_task\": $(printf '%s' "$PROMPT" | head -c 200 | jq -Rs .)}" \
  > /dev/null 2>&1

exit 0
