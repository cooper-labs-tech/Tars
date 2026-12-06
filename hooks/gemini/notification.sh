#!/bin/bash
source "$(dirname "${BASH_SOURCE[0]}")/../tars-hook.sh"
# Notification hook for tars (Gemini CLI)

INPUT=$(cat)

SESSION_ID=$(echo "$INPUT" | jq -r '.session_id // empty')
MESSAGE=$(echo "$INPUT" | jq -r '.message // empty')
NOTIFICATION_TYPE=$(echo "$INPUT" | jq -r '.notification_type // empty')
CWD=$(echo "$INPUT" | jq -r '.cwd // empty')

# Gemini CLI's one notification, ToolPermission (packages/core/src/hooks/types.ts),
# is the route's permission_prompt. Another type, or none, posts nothing: the
# route requires a type it knows, and answered 400 to every post without one.
if [ "$NOTIFICATION_TYPE" != "ToolPermission" ]; then
  echo '{"continue":true,"suppressOutput":true}'
  exit 0
fi

# The Tars that spawned this agent, not whoever happens to own 31415:
# CLAUDE_MGR_API_URL is in the pty environment and follows DOROTHY_API_PORT.
API_URL="${CLAUDE_MGR_API_URL:-http://127.0.0.1:31415}"

AGENT_ID="${DOROTHY_AGENT_ID:-$SESSION_ID}"
PROJECT_PATH="${DOROTHY_PROJECT_PATH:-$CWD}"

# Forward notification to tars
if [ -n "$MESSAGE" ]; then
  # Built by jq, every value escaped: a project path holding a quote or a
  # backslash, pasted raw, made the body invalid and the route answered 400.
  # The message keeps echo's newline, as it always had (and the node runner).
  BODY=$(jq -n \
    --arg agent_id "$AGENT_ID" \
    --arg session_id "$SESSION_ID" \
    --argjson message "$(echo "$MESSAGE" | jq -Rs .)" \
    --arg project_path "$PROJECT_PATH" \
    '{agent_id: $agent_id, session_id: $session_id, type: "permission_prompt", message: $message, project_path: $project_path}')
  curl -s --max-time 3 -X POST "$API_URL/api/hooks/notification" -H @<(tars_auth) \
    -H "Content-Type: application/json" \
    -d "$BODY" \
    > /dev/null 2>&1 &
fi

echo '{"continue":true,"suppressOutput":true}'
exit 0
