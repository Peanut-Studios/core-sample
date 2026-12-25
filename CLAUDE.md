# Game repo rules

This repo is one small game made from the studio web template (`MiBingy/web-game-template`). Read `GAME.md` first: it is the design and the scope.

## Scope
- z asked for this game to be ambitious (2026-12-16): one core verb (drill) and a 1 to 3 minute dive, inside a long progression (4 planets, upgrade tree, codex). `GAME.md` is the scope.
- Cut features before cutting polish. If it is not in `GAME.md`, it is out of scope.
- `docs/ARCHITECTURE.md` is the contract between modules (state shape, events, data schema). Change it together with the code.

## Stack and layout
- Plain JavaScript ES modules, HTML and CSS. No bundler, no framework, no build step: `game/` is the web build.
- `game/index.html` the page, `game/css/style.css` the interface, `game/js/` code, `game/assets/` sprites and fonts, `tests/` the playtest, `tools/` scripts.
- Keep the rules pure and runnable in Node (`data.js`, `logic.js`: no DOM). Drawing lives in `scene.js`, the page in `index.html` and `main.js`. Split `main.js` (for example a `ui.js`) once it grows past ~300 lines.
- `window.__pw` exposes the game for the browser smoke test. Keep it working.

## Look (risograph print; the quality bar is the Relic Road artifact)
- This game is NOT pixel art. Everything is a risograph print: cream paper, two flat inks per planet that overprint (multiply), halftone dots, slight misregistration, paper grain.
- The interface is crisp HTML and CSS: Archivo Black for headings and buttons, Space Mono for body text and numbers, paper panels with 2px ink borders, offset block-print shadows on buttons, toasts, tooltips, modals, small animations.
- The play area is a 480x270 logical canvas drawn crisp at the device pixel ratio (vector paths, smoothing on), scaled to fit.
- All sprites are game-icons.net silhouettes (CC BY 3.0). Name an icon as a quoted string in `game/js/*.js` or `index.html`, then run `node tools/import_icons.mjs` to regenerate `game/js/icons.js`.
- Colors: the `:root` variables in `style.css`, plus each planet's inks in `data.js`.
- Every asset not made in this repo gets a line in `CREDITS.md` with its source and license. No asset without a known license.

## Done means
- `tools/verify.sh` passes: syntax check, the playtest (rules and bot runs), the web build (under 10 MB) and the browser smoke test, where the bot plays a whole run by clicking the real interface with no script errors.
- Look at the screenshots in `build/screens/` before calling a visual change done.
- The playtest bot (`game/js/bot.js`) still plays the real mechanic. When the mechanic changes, update the bot and keep (or add) checks. Never delete a check to get green.
- `itch/cover.png` (630x500) is up to date: run `node tools/cover.mjs` after art changes. itch.io has no cover API, so tell the person to upload it by hand.
- `itch/devlog/YYYY-MM-DD-short-name.md` tells players about an update. Add one in the same change whenever the game is public on itch.io and a player would notice what is new or fixed. Leave it out for internal, docs or store page work and before the game is public. The studio PC publishes it as an itch.io devlog by itself once that build is live, so never post by hand. The file starts with a `---` line, `title: ...`, `type: general` (`major` only for real new content, never for fixes) and another `---` line, then the text (same markup as the `page.json` description, plus `**bold**`). Keep it short and in plain words for players: what changed and what they had complained about. Only claim what this update contains and you have checked, and name known problems that are still open. One file per update; a posted file is never posted again.
- Work on a `claude/*` branch and push it. A green build of the branch ships it: `automerge.yml` merges its PR, or opens one itself (or merges the branch straight into main) when none is open, and `main` auto-ships to itch.io. Open a PR when your session can; it is fine if it cannot. Never ask the person to click or merge. To keep a branch from shipping, open it as a draft PR or label its PR `hold`.

## Git
- Small commits with plain messages. PR description: what changed, how it was verified (paste the playtest output).

## Starting a new game from this template
- This game replaced the template's sample game. `tools/check_sample.mjs` (the first step of `verify.sh`) fails the build if the sample's name or a `SAMPLE` marker comes back.
- Keep the frame: top bar, stage panel, modal, tooltip, toasts, `style.css` base styles, `window.__pw`, `serve.mjs`, `verify.sh`, `ship.sh`, the workflows.
- Icons face all sorts of ways. Declare each creature or vehicle icon's `FACING` in `data.js` (check it by eye) and mirror or rotate so the pod points its drill where it drills and every worm looks at the pod, in the scene, the UI and the cover. The playtest checks every character declares it.
- Pocket Warband (`MiBingy/pocket-warband`) is the full reference game: shop, synergies, battle scene with projectiles and bosses, modals.
