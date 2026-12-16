#!/usr/bin/env bash
# Uploads build/web to itch.io with butler.
# Needs: BUTLER_API_KEY, ITCH_USER, ITCH_GAME (the game's URL slug on itch.io).
set -euo pipefail
cd "$(dirname "$0")/.."
: "${BUTLER_API_KEY:?set BUTLER_API_KEY}" "${ITCH_USER:?set ITCH_USER}" "${ITCH_GAME:?set ITCH_GAME}"
[ -f build/web/index.html ] || { echo "ship: run tools/verify.sh first"; exit 1; }
if ! command -v butler >/dev/null; then
  mkdir -p "$HOME/.local/butler"
  curl -fsSL -o /tmp/butler.zip https://broth.itch.zone/butler/linux-amd64/LATEST/archive/default
  unzip -oq /tmp/butler.zip -d "$HOME/.local/butler" && chmod +x "$HOME/.local/butler/butler"
  export PATH="$HOME/.local/butler:$PATH"
fi
version="$(git rev-list --count HEAD)-$(git rev-parse --short HEAD)"
butler push build/web "${ITCH_USER}/${ITCH_GAME}:html5" --userversion "$version" --if-changed
