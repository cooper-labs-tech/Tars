#!/bin/bash
# SessionStart hook for Tars (Antigravity CLI, agy): a conversation's first prompt.
#
# agy 1.5.27 sends it once per conversation, at the first prompt (it carries
# lastUserInput), and not when a conversation is resumed with --conversation
# (measured): a resumed conversation is adopted at its first turn instead
# (turn-start.sh, the registration fallback of hooks-routes.ts). Its stdin is
# camelCase JSON; the conversation id is the session Tars knows the agent by.
#
# The hooks are agy's global ones (~/.gemini/config/hooks.json): an agy the
# user runs by hand runs them too, and has no agent id. It posts nothing.
[ -n "${DOROTHY_AGENT_ID:-}" ] || exit 0
# Which CLI posts (tars-hook.sh sends it as X-Tars-Cli-Pid): agy sets no
# CLAUDE_PID, and the hook's parent is agy itself (measured). Never one
# inherited: an agy started inside another agent's terminal must not pass for
# that terminal's CLI and take its session (the Audit's L1 on #871).
CLAUDE_PID=$PPID
source "$(dirname "${BASH_SOURCE[0]}")/../tars-hook.sh"

INPUT=$(cat)
SESSION_ID=$(echo "$INPUT" | jq -r '.conversationId // empty')

# The Tars that spawned this agent, not whoever happens to own 31415:
# CLAUDE_MGR_API_URL is in the pty environment and follows DOROTHY_API_PORT.
API_URL="${CLAUDE_MGR_API_URL:-http://127.0.0.1:31415}"

echo "[$(date)] AGY SESSION_START hook. AGENT_ID=$DOROTHY_AGENT_ID SESSION_ID=$SESSION_ID" >> "$HOOK_LOG"

# `source` marks it a registration: the server records the session without
# touching status. In the foreground, so it is there before the turn's start.
curl -s --max-time 3 -X POST "$API_URL/api/hooks/status" -H @<(tars_auth) \
  -H "Content-Type: application/json" \
  -d "{\"agent_id\": \"$DOROTHY_AGENT_ID\", \"session_id\": \"$SESSION_ID\", \"status\": \"running\", \"source\": \"startup\", \"cli_pid\": \"$TARS_CLI_PID\"}" \
  > /dev/null 2>&1

exit 0
