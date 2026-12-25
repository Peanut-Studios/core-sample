# Architecture: the contract between modules

Several people (agents) build this game in parallel. Each owns files; everyone codes against this contract. If you must change the contract, change this file too and say so in your report.

| File | Owner | Role |
| --- | --- | --- |
| `game/js/data.js` | content | All tuning and content: planets, tiles, ores, upgrades, perks, artifacts, fossils, critters, text. Pure data + tiny helpers. |
| `game/js/logic.js` | systems | The rules. `Game` class: meta progression, dives, world generation, economy, save/load. Pure, runs in Node. |
| `game/js/rng.js` | systems | Seeded RNG (exists: `makeRng(seed)` with `next()`, `int(a,b)`, `pick(arr)`). |
| `game/js/scene.js`, `game/js/ink.js` | art | Canvas renderer: riso look, camera, tiles, pod, critters, particles, floaters, base/surface view. |
| `game/index.html`, `game/css/style.css`, `game/js/main.js`, `game/js/ui.js`, `game/js/ui-save.js`, `game/js/save.js` | ui | The page: HUD, upgrade tree, modals, input, game loop, save timing, `window.__pw`. |
| `game/js/audio.js` | audio | WebAudio synth: sound effects for events, ambient drone per planet, mute. |
| `game/js/bot.js`, `tests/*.mjs`, `tools/verify.sh` | qa | Playtest bot, rule checks, balance runs, browser smoke test. |
| `tools/cover.html`, `tools/cover.mjs` | art | itch.io cover 630x500. |
| `game/js/icons.js` | generated | `node tools/import_icons.mjs`. Anyone may run it after naming new icons. Never hand-edit. |

## Icons
`import { ICONS, ICON_BOX } from './icons.js'` gives `{ name: svgPathD }` on a 512x512 box. Draw with `new Path2D(ICONS[name])` scaled by `size / ICON_BOX`. In HTML, use an inline `<svg viewBox="0 0 512 512"><path d="..."/></svg>` (ui.js has a helper `iconSvg(name, cls)`). Any quoted icon name in `game/js/*.js` or `game/index.html` is picked up by the importer. Browse names in `node_modules/@iconify-json/game-icons/icons.json` (4,100+ icons).

## Units and constants (in `data.js`, export `WORLD`)
```js
export const WORLD = {
  cols: 24,          // grid width in cells
  cell: 20,          // logical px per cell; canvas is 480x270 logical
  surfaceRows: 3,    // rows 0..2 are sky/base above ground; ground starts at row 3
  step: 1 / 60,      // fixed simulation step (seconds)
  upDrill: 1.5,      // drilling up into a solid cell takes this many times the normal drill time
};
```
Grid coordinates: `x` 0..cols-1 left to right, `y` 0 at the top of the sky, growing downward. Depth in metres shown to the player = `(y - surfaceRows) * 2` (so 1 row = 2 m) for rows in the ground.

## Data schema (`data.js` exports)
```js
export const INKS = { paper: '#f2ead8', black: '#1d1a24' };   // shared
export const PLANETS = [ {
  id: 'ferrum', name: 'Ferrum', blurb: '...',
  inks: { a: '#ff48b0', b: '#0078bf', paper: '#f4ead6', dark: '#1d1a24' },  // a = main ink, b = second ink
  depth: 120,               // rows of ground above the core chamber
  drain: 1,                 // optional: multiplies fuelDrain and drillFuel during dives on this planet
  bands: [                  // 4 bands top to bottom; from/to are ground rows (0 = first ground row)
    { name: 'Rust Crust', from: 0, to: 30, dirt: 'dirt-ferrum-1', rock: 0.08, bedrock: 0, gas: 0.01, lava: 0, fuel: 0.006, crate: 0.004,
      ores: [ ['copper', 0.05], ['iron', 0.02] ], critters: [], fossils: ['...'] },
    ...
  ],
  core: { hp: 400, w: 6, h: 3, shards: 3 },   // core block size in cells (centered), HP, shards paid
  artifacts: ['artifact-id', ...],            // placed one per listed id at seeded depths on this planet
  ambient: { root: 55, mode: 'minor' },       // for audio
} ];
export const TILES = {   // keyed by tile id; grid stores ids via TILE_IDS index
  empty:   { kind: 'empty' },
  'dirt-ferrum-1': { kind: 'dirt', name: 'Rust Soil', hard: 1.0, ink: 'a', shade: 0.25 },
  rock:    { kind: 'rock', name: 'Hard Rock', hard: 3.0 },
  bedrock: { kind: 'bedrock', name: 'Bedrock', hard: 6.0, tier: 2 },   // needs drill tier >= tier
  gas:     { kind: 'gas', name: 'Gas Pocket', hard: 1.0, dmg: 25, icon: 'poison-gas' },
  lava:    { kind: 'lava', name: 'Lava', hard: Infinity, heat: 12, icon: 'lava' },   // undrillable, burns when adjacent
  fuel:    { kind: 'fuel', name: 'Fuel Cell', hard: 1.0, fuel: 25, icon: 'fuel-tank' },
  crate:   { kind: 'crate', name: 'Supply Crate', hard: 1.0, credits: [20, 60], icon: 'wooden-crate' },
  copper:  { kind: 'ore', name: 'Copper', hard: 1.4, value: 4, icon: 'ore', ink: 'a' },
  artifact:{ kind: 'artifact', name: 'Artifact', hard: 2.0, icon: 'glowing-artifact' },
  fossil:  { kind: 'fossil', name: 'Fossil', hard: 1.5, icon: 'ammonite-fossil' },
  core:    { kind: 'core', name: 'Planet Core', hard: 1.0, icon: 'planet-core' },
};
export const TILE_IDS = Object.keys(TILES);       // grid cell value = index into TILE_IDS (0 = empty)
export const ORES = [...]                         // ids of TILES with kind 'ore', in value order
export const UPGRADES = [ {
  id: 'drill-power', branch: 'drill', name: 'Drill Bit', icon: 'drill', desc: 'Drill 20% faster per level.',
  max: 10, cost: { base: 30, growth: 1.55 },       // cost(level) = round(base * growth^level)
  requires: [],                                    // ids that need level >= 1
  stat: 'drillPower', per: 0.25, mode: 'pow',      // how it changes stats(): add => +per*lvl, mul => *(1+per*lvl),
                                                   // pow => *(1+per)^lvl (compounding: "+25% per level" is +25% every level).
                                                   // Applied add, then mul, then pow. Optional also: [{stat, per, mode}].
  pos: [0, 0],                                     // column, row in the tree layout for the UI
} , ...];
export const BRANCHES = [ { id: 'drill', name: 'Drill', icon: 'drill', color: 'a' }, ... ];   // 8 branches
export const PERKS = [ { id, name, icon, desc, cost: shards, stat, per, mode } ];          // 8 Core Tech perks
export const ARTIFACTS = [ { id, name, icon, lore, planet: 0, stat, per, mode } ];       // 16
export const FOSSILS = [ { id, name, icon, lore, planet: 0, credits } ];                  // 12
export const CRITTERS = { worm: { name, icon, hp, speed, dmg, bounty, sense } , ... };
export const FACING = { 'drill': 'down', worm-icon: 'left', ... };   // which way each vehicle/creature icon points: left|right|up|down|front
export const BASE_STATS = { drillPower: 1, drillTier: 1, fuelMax: 50, fuelDrain: 1, drillFuel: 0.4, hullMax: 60, cargoMax: 12,
  moveTime: 0.14, radar: 3, bombs: 0, heatShield: 0, gasFilter: 0, oreMult: 1, droneRate: 0.0105, drones: 0, armor: 0,
  fuelLoss: 0.3, wreckKeep: 0.5, ... };
// fuelMax is fuel UNITS, not seconds: the pod burns fuelDrain/s always plus drillFuel/s while drilling (x planet drain).
// fuelLoss: share of cargo pieces lost (rounded up, cheapest first) when the tank runs dry. Fractions cap at 0.9.
export const STAT_INFO = { drillPower: { label: 'Drill speed', fmt: 'x' }, fuelMax: { label: 'Tank', fmt: 'n', unit: ' fuel' }, ... };
// how upgradePreview names and prints each stat (fmt: x | pct | n | n1 | n2 | blast | speed).
// PLANETS[].droneScale multiplies drone income on that planet (falls back to scale).
export const TEXT = { tips: [...], titleBlurb, ... };
export function mustFlip(facing, want) { ... }   // keep from template, extended for up/down rotation
```
Content can add fields; systems and UI read only the fields above plus what is documented next to them.

## Game API (`logic.js`)
```js
export class Game {
  constructor({ seed, save } = {})   // save = object from toJSON() or null for a new game
  // meta (persists):
  meta = {
    planet: 0,                  // current planet index
    credits: 0, shards: 0,
    upgrades: { [id]: level }, perks: { [id]: level },
    artifacts: [ids], fossils: [ids],
    coreHp: [per planet remaining HP],  // cores keep damage between dives
    cracked: [bools per planet],
    bestDepth: [metres per planet],
    dives: 0, totalDives: 0,
    stats: { oreMined, creditsEarned, cellsDrilled, bombsUsed, wrecks },
    won: false, endless: 0,
    lastSeen: ms timestamp (set by UI via touch(now)),
    dug: [base64 per planet],   // dug map: bit (y - surfaceRows) * cols + x set for every ground cell the pod
                                // dug, bombed or passed on that planet (all dives); '' = none. Old saves load ''.
                                // Reset to '' for the planet you launch to. Encoded with encodeDug/decodeDug.
                                // A bit is cleared again if the cell turns solid (refrozen ice), so dug == open.
    worldSeed: [uint per planet], // the planet's persistent terrain seed; 0 = made at the first dive there
                                // (old saves get one then). Reset to 0 for the planet you launch to.
  }
  dugMap(p = meta.planet) -> Uint8Array   // the decoded bitset (cached, live during a dive; meta.dug[p] is
                                          // refreshed at dive end and in toJSON). dugVer bumps on each new bit.
  phase: 'base' | 'dive'
  dive: null | Dive
  events: []                    // cleared at the start of each step() and each action; read by scene/ui/audio
  stats()                       // effective stats: BASE_STATS + upgrades + perks + artifacts
  // shop
  upgradeLevel(id), upgradeCost(id) (Infinity at max), canBuy(id), buy(id) -> bool, isUnlocked(id)
  perkCost(id), canBuyPerk(id), buyPerk(id)
  // dives
  startDive()                   // phase -> 'dive', builds the PERSISTENT world of meta.planet: terrain from
                                // meta.worldSeed[p] (dirt, rock, bedrock, ice, lava/acid, shelf), meta.dug carved
                                // open (old shafts stay open, mined cells stay empty), then a per-dive seed regrows
                                // ores, gas/spore, fuel cells, crates, fossils, artifacts and critters in UNDUG ground only.
  setInput(dir)                 // 'left'|'right'|'down'|'up'|null: held direction
  bomb() -> bool
  surface()                     // end the dive now, keep all cargo (running dry costs fuelLoss of it)
  step(dt)                      // advances the dive (only in phase 'dive'); also drone income in any phase
  // after a dive ends: phase -> 'base', this.lastHaul is set (see below), events include 'dive-end'
  launch() -> bool              // after the current planet's core is cracked: go to the next planet (or win)
  idleEarnings(nowMs) -> credits // offline drone income since meta.lastSeen (capped 2 h); applies it
  touch(nowMs)                  // meta.lastSeen = nowMs
  toJSON() / static fromJSON(obj) // mid-dive, toJSON() adds `dive: snapshotDive()`; loading such a save banks it
  droneRate(s?) -> credits/s now; droneRateIf(extraDrones = 1) -> credits/s with that many more drones (pure;
                                // the shop shows "+X/s" before buying). rate = drones x droneRate x best depth (m) x droneScale.
  upgradePreview(id) / perkPreview(id) -> { id, stat, level, max, now, next, delta, rel, text, lines }
                                // now/next = stats()[stat] before/after one more level (next null at max): the
                                // tooltip numbers ARE the next dive's numbers. text = one line ("Drill speed x1.00 ->
                                // x1.25 (+25%)"), lines = context (fuel burn idle/drilling and how long a tank lasts,
                                // drone $/s, what a drill tier cuts, the dry-tank rule).
  blockInfo(x, y) -> { x, y, tile, reason, need, bomb }   // why a cell cannot be drilled (see 'blocked')
  snapshotDive() -> null | { planet, cargo, cargoCount, found, bounty, maxDepth, prevBest, cells, bombsUsed, kills, time, coreHit, coreMax, oreMult }
  bankDive(snap) -> haul        // sells a snapshot through the same code as surfacing; sets lastHaul and
                                // recovered (haul.recovered = true); emits nothing. Core damage is already in meta.
}
Dive = {
  planet, seed, cols, rows,      // rows = surfaceRows + planet.depth + core chamber rows
  grid: Uint16Array(cols*rows),  // TILE_IDS index
  hp: Float32Array(cols*rows),   // remaining drill time fraction 1..0 for the cell being drilled (0 = untouched cells keep 1)
  seen: Uint8Array(cols*rows),   // 1 = revealed by radar (ores/hazards visible)
  pod: { x, y,                   // cell coords (integers) of the cell the pod is in
         fx, fy,                 // float coords for smooth drawing (lerp toward x,y)
         dir: 'down',            // facing / last move direction
         drilling: null | { x, y, t, total },   // the cell being drilled and progress (null while blocked:
                                                // never draw drilling on a blocked cell)
         blocked: null | { x, y, tile, reason, need, bomb },  // set while the input pushes into an undrillable cell
         falling: bool,
         hover: bool },          // true after a move up: the pod stays put until Down or a sideways step
  seed (the planet's world seed), diveSeed (this dive's regrowth seed),
  lastHurt: null | source,       // source of the last hull damage
  fuel, fuelMax, hull, hullMax,
  cargo: { [oreId]: count }, cargoCount, cargoMax,
  bombs, time, depth (metres now), maxDepth,
  critters: [ { id, type, x, y, fx, fy, hp, dir } ],
  coreHit: number,               // core damage done this dive
  coreBeat: null | { phase: 'calm'|'warn'|'open', t, k },  // the core's heartbeat (data CORE_BEAT), null until the pod comes near
  found: { artifacts: [], fossils: [], crates: credits, fuelCells: n },
  over: false, reason: null | 'fuel' | 'wreck' | 'surface' | 'core',
  dugNow: Uint8Array(cols * (rows - surfaceRows)),   // 1 = ground cell dug or passed this dive (same index as meta.dug)
}
// logic.js also exports encodeDug(bytes) -> base64, decodeDug(str) -> Uint8Array, dugBit(bytes, i) -> bool.
lastHaul = { reason, ore: { [oreId]: { count, value } }, oreCredits, crateCredits, fossilCredits, bounty, total,
             lost: { [oreId]: count } (on wreck and on fuel), lostCount, lostValue (credits it would have sold for),
             lostReason: null | 'wreck' | 'fuel', wreckCause: null | hurt source (on a wreck: 'gas', 'spore', 'lava',
             'acid', 'critter:burrower', ...), depth, record: bool, artifacts: [], fossils: [], coreDamage, cracked: bool, time }
```
Movement rules: the pod always occupies one cell. Held direction: if the target cell is empty, move there (takes `moveTime`); if solid and drillable, drill it (time = `hard / drillPower`, x `WORLD.upDrill` when drilling up), then move in. Gravity: if the cell below is empty and the input does not push into something the pod can act on (an open cell, a critter, or a drillable cell in any direction, up included), the pod falls one cell per `moveTime/2`. The pod cannot leave the grid. Bedrock needs `drillTier >= tile.tier`. Lava is never drillable. Pushing into an undrillable cell does not drill: no progress, no drilling fuel, `pod.drilling` null, `pod.blocked` set and one `blocked` event per contact. A bomb clears bedrock up to `drillTier + 1 + bombTier` (one tier past the drill).
Fuel drains `fuelDrain` per second plus `drillFuel` per second while drilling, both times the planet's `drain` (copied into `dive.stats` at dive start). Fuel 0 (after the Reserve Tank) ends the dive (`reason 'fuel'`): the emergency winch drops `fuelLoss` (30%, Reserve Winch -10%/level) of the cargo pieces, rounded up, the cheapest first. Surfacing keeps everything. Hull 0 ends it (`'wreck'`, lose 1 - wreckKeep (half) of the cargo, rounded up). Drilling the core deals damage `drillPower * dt * coreDmg` instead of breaking cells; at 0 HP the dive ends with `'core'` and the planet is cracked.

## Events (objects in `game.events`, all have `type`)
```
dive-start {planet}        move {x,y,dir}            drill-start {x,y,tile}       drill {x,y,tile,progress}
dug {x,y,tile}             ore {x,y,ore,value}       cargo-full {ore}             fuel-cell {x,y,amount}
crate {x,y,credits}        fossil {x,y,id,credits}   artifact {x,y,id}            gas {x,y,dmg}
heat {dmg,source}          hurt {dmg,source}         critter-hit {id,x,y,dmg}     critter-kill {id,x,y,bounty}
critter-move {id,x,y}      bomb {x,y}                fall {x,y}                   land {x,y}
blocked {x,y,tile,reason,need,bomb}                  low-fuel {}               low-hull {}       depth-record {depth}
core-hit {dmg,hp,max}      core-crack {planet}       core-wake {}   core-warn {time}   core-pulse {hit}   core-open {time,mult}       dive-end {reason, haul}      buy {id,level}
perk {id,level}            launch {planet}           win {}                       drone-income {credits}  (at most once per second)
```
- `blocked`: once per contact (again after the input lets go or turns). reason `'tier'` (bedrock above the drill
  tier; `need` = the upgrade name that cuts it, e.g. `'Diamond Bit'`), `'lava'` (lava/acid, never drillable),
  `'floor'` (the world floor around the core), `'edge'` (map edge). `bomb` = true when a bomb would clear it.
  UI line: "BEDROCK: needs Diamond Bit or a bomb"; audio: clank.
- `hurt.source`: a tile id (`'gas'`, `'spore'`), `'critter:<type>'` (with id, critter, x, y). Heat ticks come as
  `heat {dmg, source: 'lava'|'acid'}` (not as hurt); both feed `dive.lastHurt` and `lastHaul.wreckCause`.

## Page rules
- `main.js` runs a fixed-step loop (`WORLD.step`), calling `game.step()` and feeding `game.events` to `scene.handle(events)`, `audio.handle(events)` and `ui.handle(events)` each step.
- URL params: `?seed=N` fixes seeds; `?speed=N` runs N simulation steps per frame step (smoke test); `?save=late` loads a debug save on planet 3 (for screenshots); `?fresh` ignores localStorage.
- `window.__pw = { game, state, start, dive, buy, setInput, surface, bomb, launch, ui }` for the smoke test. The DOM controls carry `data-act` and `data-dir`/`data-buy` attributes so the bot can click them: `[data-act="dive"]`, `[data-act="surface"]`, `[data-act="bomb"]`, `[data-act="launch"]`, `[data-act="continue"]` (closes the haul modal), `[data-act="new"]`, `[data-dir="left|right|down|up"]` (D-pad; press = mousedown/pointerdown sets the input, release clears it), `[data-buy="<upgrade id>"]`, `[data-perk="<perk id>"]`.
- `body[data-ready="1"]` once loaded.
- Keys: at base Enter/Space = DIVE whatever has focus (cards never keep focus); on the haul/intro/offline/launch/win/title cards Enter/Space presses the main button. First-dive field notes live in `ui-hints.js` (seen flags in localStorage `core-sample.hints`, not in the save).
- Core crack hand-off: on `core-crack` the scene plays its sequence over `game.lastDive` for `scene.crackMs()` ms (`scene.crackActive()` is true meanwhile; `ui.holdDive` keeps the dive HUD up), then main.js opens the haul modal (titled CORE CRACKED) and the crack modal. `scene.crackHold()` keeps the cracked chamber on the canvas while those modals are open; the base view (with the dug map) returns after.
