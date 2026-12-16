# Game repo rules

This repo is one small game made from the studio web template (`MiBingy/web-game-template`). Read `GAME.md` first: it is the design and the scope.

## Scope (jam rules)
- One core mechanic, one screen, a 1 to 3 minute loop. Ship in 2 to 4 days.
- Cut features before cutting polish. If it is not in `GAME.md`, it is out of scope.

## Stack and layout
- Plain JavaScript ES modules, HTML and CSS. No bundler, no framework, no build step: `game/` is the web build.
- `game/index.html` the page, `game/css/style.css` the interface, `game/js/` code, `game/assets/` sprites and fonts, `tests/` the playtest, `tools/` scripts.
- Keep the rules pure and runnable in Node (`data.js`, `logic.js`: no DOM). Drawing lives in `scene.js`, the page in `index.html` and `main.js`. Split `main.js` (for example a `ui.js`) once it grows past ~300 lines.
- `window.__pw` exposes the game for the browser smoke test. Keep it working.

## Look (the bar is the Relic Road artifact)
- The interface is crisp HTML and CSS at full resolution: Press Start 2P for headings and buttons, VT323 for body text, dark panels with 2px borders, inset-shadow buttons, toasts, tooltips, modals, small animations.
- Only the play area is pixel art: a 320x180 canvas scaled by whole numbers with `image-rendering: pixelated`. Sprites are 16x16 drawn at 2x (big things 3x or 4x).
- Colors: the `:root` variables in `style.css`, plus the canvas theme in `data.js`. Imported art packs keep their own colors.
- Every asset not made in this repo gets a line in `CREDITS.md` with its source and license. No asset without a known license.

## Done means
- `tools/verify.sh` passes: syntax check, the playtest (rules and bot runs), the web build (under 10 MB) and the browser smoke test, where the bot plays a whole run by clicking the real interface with no script errors.
- Look at the screenshots in `build/screens/` before calling a visual change done.
- The playtest bot (`game/js/bot.js`) still plays the real mechanic. When the mechanic changes, update the bot and keep (or add) checks. Never delete a check to get green.
- `itch/cover.png` (630x500) is up to date: run `node tools/cover.mjs` after art changes. itch.io has no cover API, so tell the person to upload it by hand.
- Work on a `claude/*` branch and open a PR. It merges itself when CI passes (`automerge.yml`), and `main` auto-ships to itch.io. Never wait for the person to merge.

## Git
- Small commits with plain messages. PR description: what changed, how it was verified (paste the playtest output).

## Starting a new game from this template
- The template ships a tiny sample game, "Slime Smack". Everything marked `SAMPLE` is meant to be replaced: `data.js`, `logic.js`, `bot.js`, the play parts of `scene.js`, `index.html` and `main.js`, the checks in `tests/`, and `tools/cover.html`.
- Keep the frame: top bar, stage panel, modal, tooltip, toasts, `style.css` base styles, `window.__pw`, `serve.mjs`, `verify.sh`, `ship.sh`, the workflows.
- Pick sprites from `art_sources/atlas` (`tools/atlas_sheet.py` makes a contact sheet), list them in `tools/import_art.py`, and credit them.
- Atlas sprites face all sorts of ways. Declare each character's `FACING` in `data.js` (check it by eye on the contact sheet) and draw with `drawSprite(..., want)` so every character looks at what it fights, in the scene, the UI (CSS `scaleX(-1)`) and the cover. The playtest checks every character declares it.
- Pocket Warband (`MiBingy/pocket-warband`) is the full reference game: shop, synergies, battle scene with projectiles and bosses, modals.
