#!/usr/bin/env bash
# Create a new game repo from the web template and wire it to itch.io.
# Usage: tools/new_game.sh <repo-name> [itch-game-slug]   (slug defaults to the repo name)
# Needs: gh (logged in), BUTLER_API_KEY in the environment. ITCH_USER defaults to mibingy in CI.
set -euo pipefail
name="${1:?repo name}"; slug="${2:-$1}"
owner="$(gh api user --jq .login)"
: "${BUTLER_API_KEY:?set BUTLER_API_KEY}"
gh repo create "$owner/$name" --private --template "$owner/web-game-template" --clone
[ "$slug" = "$name" ] || gh variable set ITCH_GAME -R "$owner/$name" --body "$slug"
gh secret set BUTLER_API_KEY -R "$owner/$name" --body "$BUTLER_API_KEY"
echo "Created $owner/$name. Create the itch.io page '$slug' (Kind: HTML, Draft) before the first push to main."
