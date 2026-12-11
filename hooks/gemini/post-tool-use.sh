#!/bin/bash
source "$(dirname "${BASH_SOURCE[0]}")/../tars-hook.sh"
# Which CLI posts: gemini itself, never a CLAUDE_PID inherited (tars_cli_pid_of, BAC-668).
TARS_CLI_PID=$(tars_cli_pid_of "$PPID" gemini)
# Post-tool-use hook for tars memory system (Gemini CLI)

INPUT=$(cat)

TOOL_NAME=$(echo "$INPUT" | jq -r '.tool_name // empty')
SESSION_ID=$(echo "$INPUT" | jq -r '.session_id // empty')
CWD=$(echo "$INPUT" | jq -r '.cwd // empty')

if [ -z "$TOOL_NAME" ]; then
  echo '{"continue":true,"suppressOutput":true}'
  exit 0
fi

# The Tars that spawned this agent, not whoever happens to own 31415:
# CLAUDE_MGR_API_URL is in the pty environment and follows DOROTHY_API_PORT.
API_URL="${CLAUDE_MGR_API_URL:-http://127.0.0.1:31415}/api/memory/remember"

AGENT_ID="${DOROTHY_AGENT_ID:-$SESSION_ID}"
PROJECT_PATH="${DOROTHY_PROJECT_PATH:-$CWD}"

# jq-built payload: tool input contains quotes/newlines that would break
# naive JSON interpolation (observation dropped) or inject extra fields.
# The CLI's own token: it names this agent. The shared file only when Tars
# did not start this CLI and gave it none.
# The CLI's own token, once its port proved it is this CLI's Tars; the shared
# file only when Tars did not start this CLI and gave it none (tars-hook.sh).
API_TOKEN="$TARS_READ_TOKEN"

store_observation() {
  local content="$1"
  local type="$2"
  # No token to present: the port did not prove it is this CLI's Tars.
  [ -n "$API_TOKEN" ] || return 0

  local payload
  payload=$(jq -n \
    --arg agent_id "$AGENT_ID" \
    --arg project_path "$PROJECT_PATH" \
    --arg content "$content" \
    --arg type "$type" \
    '{agent_id: $agent_id, project_path: $project_path, content: $content, type: $type}')

  curl -s --max-time 3 -X POST "$API_URL" \
    -H "Content-Type: application/json" \
    -H @<(printf "Authorization: Bearer %s" "$API_TOKEN") \
    -d "$payload" \
    > /dev/null 2>&1 &
}

case "$TOOL_NAME" in
  "Write")
    FILE_PATH=$(echo "$INPUT" | jq -r '.tool_input.file_path // empty')
    [ -n "$FILE_PATH" ] && store_observation "Created/wrote file: $FILE_PATH" "file_edit"
    ;;
  "Edit")
    FILE_PATH=$(echo "$INPUT" | jq -r '.tool_input.file_path // empty')
    [ -n "$FILE_PATH" ] && store_observation "Edited file: $FILE_PATH" "file_edit"
    ;;
  "Bash"|"Shell")
    COMMAND=$(echo "$INPUT" | jq -r '.tool_input.command // empty' | head -c 200)
    [ -n "$COMMAND" ] && store_observation "Ran command: $COMMAND" "command"
    ;;
  *)
    if [[ "$TOOL_NAME" == mcp__* ]]; then
      store_observation "Used MCP tool: $TOOL_NAME" "tool_use"
    fi
    ;;
esac

echo '{"continue":true,"suppressOutput":true}'
exit 0
