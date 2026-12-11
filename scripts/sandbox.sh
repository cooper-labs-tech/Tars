#!/bin/bash
# Lance la NOUVELLE Tars en bac à sable, à côté de l'app de prod.
#
# Isolation :
#   - HOME pointé sur ~/Tars-sandbox  → ~/.tars (agents, settings, token),
#     ~/.claude (mémoire, MCP, hooks) et ~/Library/Application Support/Tars
#     (localStorage, fenêtres) sont des copies de test, jamais les vrais.
#   - API sur le port 31499              → aucun conflit avec la prod (31415).
#   - Les hooks suivent CLAUDE_MGR_API_URL, que Tars injecte depuis
#     DOROTHY_API_PORT : un agent du bac poste donc bien sur 31499. Ils
#     codaient 31415 en dur, et la promesse ci-dessous etait fausse.
#
# La prod qui tourne n'est ni vue, ni touchée. Le bac à sable est PERSISTANT
# entre les lancements (settings/agents de test conservés) :
#   rm -rf ~/Tars-sandbox   pour repartir de zéro.
#
# Claude's sign-in is not shared: sign in once in the sandbox; it is kept in
# the sandbox's own keychain, never in yours.

set -e

SANDBOX="$HOME/Tars-sandbox"
# La build de test, que npm run electron:pack nomme "Tars Sandbox", avec son
# propre identifiant et sa propre icone : une copie de test ne passe jamais pour
# la vraie Tars dans le Dock (point 13 du plan, 19/10).
APP="${1:-$(dirname "$0")/../release/mac-arm64/Tars Sandbox.app}"
# L'executable porte le nom de l'app : "Tars Sandbox", ou "Tars" pour une release passee en argument.
BIN="$APP/Contents/MacOS/$(basename "$APP" .app)"

if [ ! -x "$BIN" ]; then
  echo "App introuvable: $APP"
  echo "Construis-la d'abord (npm run build:renderer puis npm run electron:pack) ou passe le chemin: scripts/sandbox.sh \"/chemin/Tars Sandbox.app\""
  exit 1
fi

mkdir -p "$SANDBOX"
echo "Sandbox HOME : $SANDBOX"
echo "API port     : 31499 (prod intacte sur 31415)"
echo "App          : $APP"

# The sandbox's own keychain. With CFFIXED_USER_HOME, macOS looks for the
# keychains under the sandbox, where there were none: the claude CLI could
# neither read a sign-in nor store one, and signing in looped (11/12). Every
# security call below runs in the sandbox's environment, so it reads and writes
# the sandbox's keychain list, never yours. macOS only: elsewhere there is no
# CFFIXED_USER_HOME and no security command.
#
# It never opens a window. No call below reads or writes what a keychain holds:
# only the list, the default, the lock and the settings, and the unlock is given
# its password (-p). The keychain is unlocked here, at every launch, before the
# app starts and so before any claude reads it (a locked one would make each
# read ask for its password in a window), and set to lock neither after a
# timeout nor on sleep (set-keychain-settings with no -l, -u or -t), once
# unlocked.
if [ "$(uname)" = Darwin ]; then
  KEYCHAIN="$SANDBOX/Library/Keychains/sandbox.keychain-db"
  SANDBOX_REAL="$(cd "$SANDBOX" && pwd -P)"
  sandbox_security() { HOME="$SANDBOX" CFFIXED_USER_HOME="$SANDBOX" security "$@"; }
  # Refuse rather than replace the real list: the default keychain this
  # environment answers must be none yet, or one under the sandbox.
  CURRENT="$(sandbox_security default-keychain -d user 2>/dev/null | tr -d '" ' || true)"
  case "$CURRENT" in
    ""|"$SANDBOX"/*|"$SANDBOX_REAL"/*) ;;
    *)
      echo "Refused: the sandbox's default keychain is $CURRENT, outside $SANDBOX. Nothing was changed."
      exit 1
      ;;
  esac
  # security keeps the list in Library/Preferences, and says nothing when it
  # cannot: without that folder the settings below are lost (measured 11/12).
  mkdir -p "$SANDBOX/Library/Keychains" "$SANDBOX/Library/Preferences"
  if [ ! -f "$KEYCHAIN" ]; then
    # An empty password on purpose: a throwaway keychain for test sign-ins,
    # gone with rm -rf ~/Tars-sandbox.
    sandbox_security create-keychain -p "" "$KEYCHAIN"
  fi
  sandbox_security list-keychains -d user -s "$KEYCHAIN"
  sandbox_security default-keychain -d user -s "$KEYCHAIN"
  sandbox_security unlock-keychain -p "" "$KEYCHAIN"
  sandbox_security set-keychain-settings "$KEYCHAIN"
  CURRENT="$(sandbox_security default-keychain -d user 2>/dev/null | tr -d '" ' || true)"
  case "$CURRENT" in
    "$KEYCHAIN"|"$SANDBOX_REAL/Library/Keychains/sandbox.keychain-db") ;;
    *)
      echo "The sandbox's keychain could not be made its default (it answers: ${CURRENT:-none}): a sign-in to Claude would loop."
      exit 1
      ;;
  esac
fi

LOG="$SANDBOX/tars.log"
# HOME ne suffit pas sur macOS : Electron trouve le dossier personnel, et donc
# son profil (~/Library/Application Support), par le systeme et non par HOME.
# Sans CFFIXED_USER_HOME, le bac a sable ouvrait le profil de la Tars vivante
# et app.getPath('home') repondait le vrai dossier (mesure le 16/09).
HOME="$SANDBOX" CFFIXED_USER_HOME="$SANDBOX" DOROTHY_API_PORT=31499 nohup "$BIN" "$@" > "$LOG" 2>&1 &
disown
echo "PID $! — les deux Tars tournent en parallèle. Logs: $LOG"
