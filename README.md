# Core Sample

Drill a hostile planet to its core, one dive at a time.

Drill down through a hostile planet, haul ore back up, and spend it on a better rig. Each dive lasts a minute or two; every upgrade takes you deeper.

- Play: https://mibingy.itch.io/core-sample
- Design and scope: `GAME.md`. Repo rules: `CLAUDE.md`.
- Plain JavaScript ES modules, HTML and CSS, no build step: `game/` is the web build. Made from the studio web template (`Peanut-Studios/web-game-template`).

## Commands
```bash
npm run dev               # serve game/ on http://127.0.0.1:8080/ (add ?seed=123 for a fixed game)
node tests/playtest.mjs   # rule checks + the bot plays whole games
node tests/smoke.mjs      # the bot plays a whole game in Chromium by clicking; screenshots to build/screens
tools/verify.sh           # everything above + the web build in build/web
node tools/cover.mjs      # itch.io cover to itch/cover.png, from tools/cover.html
python3 tools/atlas_sheet.py slime bat   # contact sheet of art_sources/atlas folders, to pick sprites
python3 tools/import_art.py              # copy the picks into game/assets/sprites
tools/ship.sh             # butler push build/web to itch.io (CI does this from main)
```
Playwright: `npm ci && npx playwright install chromium` (CI does this).

## Shipping
Push a `claude/*` branch. When its `build` passes, `.github/workflows/automerge.yml` merges it into `main`, and the main build ships to itch.io. Open the branch as a draft PR, or label its PR `hold`, to stop that. `tools/verify.sh` first runs `tools/check_sample.mjs`, which fails the build if any of the template's sample game comes back.
