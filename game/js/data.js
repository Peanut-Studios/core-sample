// All tuning and content for Core Sample. Pure data + tiny helpers, no DOM.
// Every balance number lives in this file. Contract: docs/ARCHITECTURE.md.
//
// BALANCE MAP (targets the QA bot checks; tune here, nowhere else):
//  - Worlds are persistent (meta.worldSeed + the dug map): you dig each cell once, old shafts stay open, ore
//    regrows only in undug ground. So the first descent is the work: Ferrum dirt gets much harder with depth
//    (0.6 / 1.6 / 3.0 / 5.5) and the core is first reached around dive 5-7, then cracks in 2-4 visits (300 HP).
//  - First dive: 50 fuel, 12 cargo, about 60 to 160 credits. A dry tank drops 30% of the cargo (Reserve Winch).
//  - Early upgrades cost 20 to 60 and grow x1.7 to x2 per level: one or two buys per dive. Speed lines compound
//    ('pow'): Drill Bit is exactly +25% drill speed every level, Fuel Injector -10% burn every level.
//  - First drone (150) pays back in ~1.5-3.5 minutes at the best depth you have when you can afford it.
//  - Cores 300 / 3.3k / 35k / 110k HP. Gates: drill tier 2/3/4 bedrock shelves. Planets burn fuel faster
//    (PLANETS[].drain 1.4 / 1.8 / 2.2) so a big tank keeps dives at 1 to 3 minutes.
//  - Whole game (bot, 20 seeds): ~55-62 dives (Ferrum ~8, Glacies ~11, Verdance ~16, Pyre ~22), median dive ~105 s.

export const WORLD = {
  cols: 24,
  cell: 20,
  surfaceRows: 3,
  step: 1 / 60,
  coreRows: 6, // rows of the core chamber below the last band
  metresPerRow: 2,
  idleCapHours: 2, // offline drone income cap (BASE_STATS.idleCap can raise it)
  upDrill: 1.5,    // drilling up into a solid cell takes this many times the normal drill time
};

// The core's heartbeat (logic.stepCore): it wakes when the pod is within `wake` rows of its top,
// then loops calm -> warn -> pulse -> open. The pulse hurts a pod touching it for hurt x hullMax;
// while open its seams are exposed and drilling or a bomb does mult x damage.
export const CORE_BEAT = { wake: 3, calm: 3.0, warn: 1.0, open: 1.8, mult: 2, hurt: 0.3 };

export const INKS = { paper: '#f2ead8', black: '#1d1a24' };

// Base stats of the pod before any upgrade. Upgrades/perks/artifacts change these via { stat, per, mode }:
//   mode 'add' => stat + per * level      mode 'mul' => stat * (1 + per * level)   (per < 0 shrinks a stat)
//   mode 'pow' => stat * (1 + per) ^ level  (compounding: "+25% per level" is exactly +25% on every level)
// Apply every 'add' first, then every 'mul', then every 'pow' (see computeStats below). Fractions cap at 0.9.
export const BASE_STATS = {
  drillPower: 1,     // drill time of a cell = tile.hard / drillPower (seconds)
  drillTier: 1,      // bedrock needs drillTier >= tile.tier
  fuelMax: 50,       // fuel units in the tank (not seconds: idle burn is fuelDrain/s, drilling adds drillFuel/s)
  fuelDrain: 1,      // fuel per second, always
  drillFuel: 0.4,    // extra fuel per second while drilling
  reserveFuel: 0,    // once per dive, when fuel hits 0, refill this much instead of ending the dive
  fuelLoss: 0.3,     // fraction of cargo pieces lost (rounded up, cheapest first) when the tank runs dry
  hullMax: 60,
  hullRegen: 0,      // hull points repaired per second during a dive
  cargoMax: 12,      // ore pieces
  wreckKeep: 0.5,    // fraction of cargo kept on a wreck
  moveTime: 0.14,    // seconds per cell when moving through empty space
  radar: 3,          // reveal radius in cells (ores and hazards)
  oreSense: 0,       // extra radius in cells that reveals ores only
  artifactSense: 0,  // radius in cells that reveals artifacts and fossils (0 = only by radar)
  bombs: 0,          // bombs per dive
  bombRadius: 1,     // 1 = 3x3, 2 = 5x5, 3 = 7x7. Bombs clear everything except lava and core blocks.
  bombTier: 0,       // bombs clear bedrock up to drillTier + 1 + bombTier (one tier past the drill)
  bombCore: 0.012,   // a bomb touching the core deals max(10, bombCore x core HP): 1.2% per bomb (10 HP on Ferrum)
  heatShield: 0,     // 0..0.9 fraction of heat (lava, acid) damage blocked
  gasFilter: 0,      // 0..0.9 fraction of gas and spore damage blocked
  armor: 0,          // 0..0.9 fraction of critter damage blocked
  oreMult: 1,        // ore sell value multiplier
  coreDmg: 1,        // multiplier on core damage
  drones: 0,         // number of drones
  droneRate: 0.0105, // credits per second per drone per metre of best depth on the current planet (x PLANETS[].droneScale)
  idleCap: 2,        // hours of offline drone income kept
  bounty: 1,         // critter bounty multiplier
  fuelCellBonus: 1,  // fuel cell multiplier
  crateBonus: 1,     // supply crate credits multiplier
  fossilBonus: 1,    // fossil credits multiplier
};
// How upgradePreview (logic.js) names and prints each stat. fmt: 'x' multiplier, 'pct' fraction as %,
// 'n' whole number, 'n1'/'n2' decimals, 'blast' bomb size, 'speed' cells per second from moveTime.
export const STAT_INFO = {
  drillPower: { label: 'Drill speed', fmt: 'x' },
  drillTier: { label: 'Drill tier', fmt: 'n' },
  coreDmg: { label: 'Core damage', fmt: 'x' },
  fuelMax: { label: 'Tank', fmt: 'n', unit: ' fuel' },
  fuelDrain: { label: 'Fuel burn', fmt: 'n2', unit: '/s' },
  drillFuel: { label: 'Extra burn while drilling', fmt: 'n2', unit: '/s' },
  fuelCellBonus: { label: 'Fuel per cell', fmt: 'x' },
  reserveFuel: { label: 'Reserve fuel', fmt: 'n', unit: ' fuel' },
  fuelLoss: { label: 'Cargo lost on a dry tank', fmt: 'pct' },
  hullMax: { label: 'Hull', fmt: 'n' },
  hullRegen: { label: 'Repair', fmt: 'n1', unit: ' hull/s' },
  gasFilter: { label: 'Gas damage blocked', fmt: 'pct' },
  armor: { label: 'Critter damage blocked', fmt: 'pct' },
  heatShield: { label: 'Heat blocked', fmt: 'pct' },
  cargoMax: { label: 'Cargo', fmt: 'n', unit: ' slots' },
  wreckKeep: { label: 'Cargo kept on a wreck', fmt: 'pct' },
  radar: { label: 'Radar', fmt: 'n', unit: ' cells' },
  oreSense: { label: 'Ore scan past radar', fmt: 'n', unit: ' cells' },
  artifactSense: { label: 'Relic sense', fmt: 'n', unit: ' cells' },
  bombs: { label: 'Bombs per dive', fmt: 'n' },
  bombRadius: { label: 'Blast', fmt: 'blast' },
  moveTime: { label: 'Tunnel speed', fmt: 'speed' },
  drones: { label: 'Drones', fmt: 'n' },
  droneRate: { label: 'Drone pay', fmt: 'x' },
  idleCap: { label: 'Offline cap', fmt: 'n', unit: ' h' },
  oreMult: { label: 'Ore price', fmt: 'x' },
  crateBonus: { label: 'Crate pay', fmt: 'x' },
  bounty: { label: 'Critter bounty', fmt: 'x' },
  fossilBonus: { label: 'Fossil pay', fmt: 'x' },
};
// Stats that are fractions and must stay in 0..FRACTION_CAP after all bonuses.
export const FRACTION_STATS = ['heatShield', 'gasFilter', 'armor', 'wreckKeep', 'fuelLoss'];
export const FRACTION_CAP = 0.9;

// ---------------------------------------------------------------------------------------------
// TILES. kind: empty | dirt | rock | bedrock | gas | lava | ice | fuel | crate | ore | artifact | fossil | core
//  hard = seconds to drill at drillPower 1. ink = 'a' | 'b' (which planet ink fills it), shade = halftone 0..1.
//  'ice' drills like dirt; optional rule: a drilled ice cell refreezes after `refreeze` seconds unless the pod is in it.
//  'gas' explodes when drilled for dmg x planet.danger (gasFilter blocks). 'lava' is undrillable and burns
//  heat x planet.danger per second while adjacent (heatShield blocks). Acid is a kind 'lava' tile.
// ---------------------------------------------------------------------------------------------
export const TILES = {
  empty: { kind: 'empty' },
  // Ferrum dirt (soft)
  'dirt-ferrum-1': { kind: 'dirt', name: 'Rust Soil', hard: 0.6, ink: 'a', shade: 0.18 },
  'dirt-ferrum-2': { kind: 'dirt', name: 'Iron Clay', hard: 1.6, ink: 'a', shade: 0.32 },
  'dirt-ferrum-3': { kind: 'dirt', name: 'Red Shale', hard: 3.0, ink: 'b', shade: 0.25 },
  'dirt-ferrum-4': { kind: 'dirt', name: 'Magnetite Bed', hard: 5.5, ink: 'b', shade: 0.4 },
  // Glacies dirt
  'dirt-glacies-1': { kind: 'dirt', name: 'Rime Dust', hard: 1.0, ink: 'a', shade: 0.15 },
  'dirt-glacies-2': { kind: 'dirt', name: 'Packed Firn', hard: 1.3, ink: 'a', shade: 0.3 },
  'dirt-glacies-3': { kind: 'dirt', name: 'Blue Glacier', hard: 1.65, ink: 'b', shade: 0.25 },
  'dirt-glacies-4': { kind: 'dirt', name: 'Abyssal Ice', hard: 2.0, ink: 'b', shade: 0.42 },
  // Verdance dirt
  'dirt-verdance-1': { kind: 'dirt', name: 'Leaf Mould', hard: 2.0, ink: 'a', shade: 0.18 },
  'dirt-verdance-2': { kind: 'dirt', name: 'Root Mat', hard: 2.4, ink: 'a', shade: 0.34 },
  'dirt-verdance-3': { kind: 'dirt', name: 'Mycelium Loam', hard: 2.9, ink: 'b', shade: 0.26 },
  'dirt-verdance-4': { kind: 'dirt', name: 'Spore Peat', hard: 3.4, ink: 'b', shade: 0.42 },
  // Pyre dirt (hardest)
  'dirt-pyre-1': { kind: 'dirt', name: 'Cinder Ash', hard: 3.6, ink: 'a', shade: 0.18 },
  'dirt-pyre-2': { kind: 'dirt', name: 'Scoria', hard: 4.2, ink: 'a', shade: 0.34 },
  'dirt-pyre-3': { kind: 'dirt', name: 'Basalt Flow', hard: 5.0, ink: 'b', shade: 0.28 },
  'dirt-pyre-4': { kind: 'dirt', name: 'Mantle Glass', hard: 6.0, ink: 'b', shade: 0.45 },
  // Hard rock: slow but always drillable (one per planet, about 2.5x that planet's dirt). Bedrock is NOT rock.
  rock: { kind: 'rock', name: 'Hard Rock', hard: 7, icon: 'rock' },
  'rock-glacies': { kind: 'rock', name: 'Pressure Ice', hard: 3.8, icon: 'rock' },
  'rock-verdance': { kind: 'rock', name: 'Petrified Trunk', hard: 6.5, icon: 'rock' },
  'rock-pyre': { kind: 'rock', name: 'Slag Boulder', hard: 12, icon: 'rock' },
  // Bedrock tiers: the planet gates. Bombs still clear them, and shelves always leave gaps.
  bedrock: { kind: 'bedrock', name: 'Bedrock', hard: 3.0, tier: 2, icon: 'stone-block' },
  'bedrock-3': { kind: 'bedrock', name: 'Deep Bedrock', hard: 7.0, tier: 3, icon: 'stone-block' },
  'bedrock-4': { kind: 'bedrock', name: 'Mantle Bedrock', hard: 14, tier: 4, icon: 'stone-block' },
  // Hazards. dmg and heat are multiplied by PLANETS[].danger.
  gas: { kind: 'gas', name: 'Gas Pocket', hard: 0.4, dmg: 22, icon: 'poison-gas' },
  spore: { kind: 'gas', name: 'Spore Cloud', hard: 1.0, dmg: 18, icon: 'mushrooms-cluster' },
  ice: { kind: 'ice', name: 'Refreezing Ice', hard: 1.5, refreeze: 6, icon: 'ice-cube', ink: 'a', shade: 0.6 },
  lava: { kind: 'lava', name: 'Lava', hard: Infinity, heat: 10, icon: 'lava' },
  acid: { kind: 'lava', name: 'Acid Pool', hard: Infinity, heat: 7, icon: 'acid' },
  // Pickups. Crates are not scaled by the planet, so each world has its own crate (x4.5 per world, like the ores).
  fuel: { kind: 'fuel', name: 'Fuel Cell', hard: 0.4, fuel: 16, icon: 'fuel-tank' },
  crate: { kind: 'crate', name: 'Supply Crate', hard: 0.4, credits: [10, 30], icon: 'wooden-crate' },
  'crate-glacies': { kind: 'crate', name: 'Frozen Cache', hard: 1.0, credits: [70, 200], icon: 'wooden-crate' },
  'crate-verdance': { kind: 'crate', name: 'Overgrown Crate', hard: 2.4, credits: [300, 900], icon: 'wooden-crate' },
  'crate-pyre': { kind: 'crate', name: 'Fireproof Strongbox', hard: 5.0, credits: [1400, 4000], icon: 'wooden-crate' },
  // Ores: value x1.45 per tier (about x4.5 per planet). Ferrum 1-4, Glacies 4-7, Verdance 8-11, Pyre 12-15.
  copper: { kind: 'ore', name: 'Copper', hard: 0.6, value: 5, icon: 'ore', ink: 'a' },
  iron: { kind: 'ore', name: 'Iron', hard: 0.8, value: 7, icon: 'stone-sphere', ink: 'b' },
  quartz: { kind: 'ore', name: 'Quartz', hard: 0.9, value: 11, icon: 'crystal-cluster', ink: 'a' },
  silver: { kind: 'ore', name: 'Silver', hard: 1.1, value: 16, icon: 'crystal-bars', ink: 'b' },
  frost: { kind: 'ore', name: 'Frost Crystal', hard: 1.5, value: 23, icon: 'floating-crystal', ink: 'a' },
  cobalt: { kind: 'ore', name: 'Cobalt', hard: 1.9, value: 33, icon: 'mineral-pearls', ink: 'b' },
  sapphire: { kind: 'ore', name: 'Sapphire', hard: 2.3, value: 48, icon: 'cut-diamond', ink: 'b' },
  sporepod: { kind: 'ore', name: 'Spore Pod', hard: 2.8, value: 70, icon: 'egg-pod', ink: 'b' },
  amber: { kind: 'ore', name: 'Amber', hard: 3.3, value: 101, icon: 'amber-mosquito', ink: 'b' },
  emerald: { kind: 'ore', name: 'Emerald', hard: 3.9, value: 146, icon: 'emerald', ink: 'a' },
  gold: { kind: 'ore', name: 'Gold', hard: 4.6, value: 212, icon: 'gold-nuggets', ink: 'b' },
  ruby: { kind: 'ore', name: 'Ruby', hard: 6.0, value: 490, icon: 'fire-gem', ink: 'a' },
  obsidian: { kind: 'ore', name: 'Obsidian', hard: 7.0, value: 710, icon: 'striking-diamonds', ink: 'a' },
  magmapearl: { kind: 'ore', name: 'Magma Pearl', hard: 8.5, value: 1030, icon: 'oyster-pearl', ink: 'b' },
  voidopal: { kind: 'ore', name: 'Void Opal', hard: 10, value: 1500, icon: 'crystalize', ink: 'a' },
  // Specials
  artifact: { kind: 'artifact', name: 'Artifact', hard: 1.0, icon: 'glowing-artifact' },
  fossil: { kind: 'fossil', name: 'Fossil', hard: 0.8, icon: 'ammonite-fossil' },
  core: { kind: 'core', name: 'Planet Core', hard: 1.0, icon: 'planet-core' },
};
export const TILE_IDS = Object.keys(TILES);
export const TILE_INDEX = Object.fromEntries(TILE_IDS.map((id, i) => [id, i]));
export const ORES = TILE_IDS.filter((id) => TILES[id].kind === 'ore').sort((a, b) => TILES[a].value - TILES[b].value);

// ---------------------------------------------------------------------------------------------
// PLANETS. Fields beyond the contract (all optional for systems, defaults in brackets):
//  gateTier   drill tier this planet's bedrock gate asks for [1]. World gen treats bedrock above this tier as
//             a wall to route around; bedrock at or below it is a real gate you need the tier for.
//  needTier   same number, for UI hints ("Diamond Bit required").
//  shelf      { at, rows, tile, gaps }: a full-width bedrock shelf at ground row `at`, `rows` thick, with `gaps`
//             open cells per row (0 = sealed: you need gateTier to pass, or nothing below it is reachable).
//             null = none. This is what makes the Drill-branch tier upgrades the planet gates.
//  droneScale multiplies drone income on this planet [scale].
//  scale      income scale of the planet (about x4.5 per world): drone income uses droneScale when set [1]. Ores, crates,
//             fossils and critter bounties carry their planet's scale in their own numbers (each world has its own).
//             Drone scale grows slower than ore (x3 per world) because drone count and chips multiply it too.
//  drain      multiplies fuel burn (base drain and drilling) during dives on this planet [1]: deeper worlds
//             take longer to dig, so a harsher burn keeps each dive at 1 to 3 minutes.
//  danger     multiplies gas, spore, lava and acid damage, and critter hp and dmg [1].
//  intro      one line shown when you arrive.
// Band fields beyond the contract:
//  rockTile ['rock'], bedrockTile ['bedrock']: which tile ids the `rock` and `bedrock` rates place.
//  tiles: [[tileId, rate]] more tiles scattered one by one like gas (ice, spore, acid, the planet's own crate).
//         Planets 2-4 leave `crate` at 0 and list their own crate tile here.
//  critters: [[critterId, weight]], critterCount: how many spawn in the band at dive start.
//  fossils: fossil ids that can be found in this band (one tile each per dive until found), fossilChance [0.5].
// Artifacts: planet.artifacts lists 4 ids; each ARTIFACTS entry has `band` (0..3) for where it is buried.
// ---------------------------------------------------------------------------------------------
export const PLANETS = [
  {
    id: 'ferrum', name: 'Ferrum', blurb: 'A rust-red rock with an iron heart.',
    intro: 'Ferrum. Soft crust, honest ore, and a heart of iron. Mind the gas.',
    inks: { a: '#ff48b0', b: '#0078bf', paper: '#f6eadb', dark: '#1d1a24' }, // Fluorescent Pink + Blue
    depth: 120, scale: 1, droneScale: 1, danger: 1, gateTier: 1, needTier: 1, shelf: null,
    bands: [
      { name: 'Rust Crust', from: 0, to: 30, dirt: 'dirt-ferrum-1', rock: 0.05, bedrock: 0, gas: 0.006, lava: 0, fuel: 0.006, crate: 0.005,
        ores: [['copper', 0.07], ['iron', 0.018]], critters: [], fossils: ['rustshell'] },
      { name: 'Iron Clay', from: 30, to: 60, dirt: 'dirt-ferrum-2', rock: 0.08, bedrock: 0, gas: 0.012, lava: 0, fuel: 0.006, crate: 0.004,
        ores: [['copper', 0.04], ['iron', 0.045], ['quartz', 0.012]], critters: [], fossils: ['plate-crawler'] },
      { name: 'Red Shale', from: 60, to: 90, dirt: 'dirt-ferrum-3', rock: 0.1, bedrock: 0.02, gas: 0.016, lava: 0, fuel: 0.007, crate: 0.004,
        ores: [['iron', 0.04], ['quartz', 0.035], ['silver', 0.01]], critters: [], fossils: ['coil-snail'] },
      { name: 'Magnetite Bed', from: 90, to: 120, dirt: 'dirt-ferrum-4', rock: 0.12, bedrock: 0.035, gas: 0.02, lava: 0, fuel: 0.008, crate: 0.004,
        ores: [['quartz', 0.035], ['silver', 0.03]], critters: [['burrower', 1]], critterCount: 2, fossils: [] },
    ],
    core: { hp: 300, w: 6, h: 3, shards: 3 },
    artifacts: ['tuning-fork', 'surveyor-lens', 'rust-idol', 'iron-heart'],
    ambient: { root: 55, mode: 'minor', wave: 'triangle', drift: 0.08 }, // A1, warm and slow
  },
  {
    id: 'glacies', name: 'Glacies', blurb: 'An ice moon that refreezes behind you.',
    intro: 'Glacies. The ice heals itself and the mites hear everything. The shelf at 76 m needs a Diamond Bit.',
    inks: { a: '#00838a', b: '#765ba7', paper: '#eef0ea', dark: '#1b2030' }, // Teal + Violet
    depth: 150, scale: 3, droneScale: 2, danger: 1.8, drain: 1.4, gateTier: 2, needTier: 2,
    shelf: { at: 38, rows: 2, tile: 'bedrock', gaps: 1 },
    bands: [
      { name: 'Rime Shelf', from: 0, to: 38, dirt: 'dirt-glacies-1', rockTile: 'rock-glacies', bedrockTile: 'bedrock', rock: 0.06, bedrock: 0.01, gas: 0.01, lava: 0, fuel: 0.006, crate: 0,
        tiles: [['crate-glacies', 0.005], ['ice', 0.04]],
        ores: [['silver', 0.06], ['frost', 0.02]], critters: [['mite', 1]], critterCount: 1, fossils: ['frost-skipper'] },
      { name: 'Firn Vaults', from: 38, to: 76, dirt: 'dirt-glacies-2', rockTile: 'rock-glacies', bedrockTile: 'bedrock', rock: 0.08, bedrock: 0.025, gas: 0.014, lava: 0, fuel: 0.006, crate: 0,
        tiles: [['crate-glacies', 0.004], ['ice', 0.06]],
        ores: [['silver', 0.03], ['frost', 0.045], ['cobalt', 0.012]], critters: [['mite', 1]], critterCount: 3, fossils: ['glass-eel'] },
      { name: 'Blue Deep', from: 76, to: 114, dirt: 'dirt-glacies-3', rockTile: 'rock-glacies', bedrockTile: 'bedrock', rock: 0.1, bedrock: 0.035, gas: 0.018, lava: 0, fuel: 0.006, crate: 0,
        tiles: [['crate-glacies', 0.004], ['ice', 0.07]],
        ores: [['frost', 0.035], ['cobalt', 0.035], ['sapphire', 0.01]], critters: [['mite', 3], ['burrower', 1]], critterCount: 4, fossils: ['tusk-mole'] },
      { name: 'Abyssal Rime', from: 114, to: 150, dirt: 'dirt-glacies-4', rockTile: 'rock-glacies', bedrockTile: 'bedrock', rock: 0.12, bedrock: 0.045, gas: 0.022, lava: 0, fuel: 0.006, crate: 0,
        tiles: [['crate-glacies', 0.004], ['ice', 0.08]],
        ores: [['cobalt', 0.035], ['sapphire', 0.03]], critters: [['mite', 2], ['burrower', 2]], critterCount: 5, fossils: [] },
    ],
    core: { hp: 3300, w: 8, h: 3, shards: 4 },
    artifacts: ['snow-lantern', 'hollow-bell', 'violet-compass', 'thaw-seed'],
    ambient: { root: 65.41, mode: 'lydian', wave: 'sine', drift: 0.05 }, // C2, glassy
  },
  {
    id: 'verdance', name: 'Verdance', blurb: 'A fungal jungle world that breathes spores.',
    intro: 'Verdance. Everything down here is alive and most of it is hungry. The shelf at 90 m needs a Plasma Bit.',
    inks: { a: '#00a95c', b: '#ff6c2f', paper: '#f2eed8', dark: '#1a2420' }, // Green + Orange
    depth: 180, scale: 9, droneScale: 3, danger: 3.2, drain: 1.8, gateTier: 3, needTier: 3,
    shelf: { at: 45, rows: 2, tile: 'bedrock-3', gaps: 1 },
    bands: [
      { name: 'Canopy Rot', from: 0, to: 45, dirt: 'dirt-verdance-1', rockTile: 'rock-verdance', bedrockTile: 'bedrock-3', rock: 0.06, bedrock: 0.012, gas: 0.008, lava: 0, fuel: 0.0045, crate: 0,
        tiles: [['spore', 0.012], ['crate-verdance', 0.005]],
        ores: [['sporepod', 0.06], ['amber', 0.018]], critters: [['crawler', 1]], critterCount: 2, fossils: ['canopy-glider'] },
      { name: 'Root Maze', from: 45, to: 90, dirt: 'dirt-verdance-2', rockTile: 'rock-verdance', bedrockTile: 'bedrock-3', rock: 0.09, bedrock: 0.025, gas: 0.008, lava: 0, fuel: 0.0045, crate: 0,
        tiles: [['spore', 0.018], ['acid', 0.006], ['crate-verdance', 0.004]],
        ores: [['sporepod', 0.03], ['amber', 0.045], ['emerald', 0.012]], critters: [['crawler', 3], ['burrower', 1]], critterCount: 4, fossils: ['root-egg'] },
      { name: 'Mycelium Deep', from: 90, to: 135, dirt: 'dirt-verdance-3', rockTile: 'rock-verdance', bedrockTile: 'bedrock-3', rock: 0.1, bedrock: 0.035, gas: 0.008, lava: 0, fuel: 0.0045, crate: 0,
        tiles: [['spore', 0.022], ['acid', 0.01], ['crate-verdance', 0.004]],
        ores: [['amber', 0.035], ['emerald', 0.035], ['gold', 0.01]], critters: [['crawler', 3], ['burrower', 2]], critterCount: 5, fossils: ['whorl-shell'] },
      { name: 'Peat Heart', from: 135, to: 180, dirt: 'dirt-verdance-4', rockTile: 'rock-verdance', bedrockTile: 'bedrock-3', rock: 0.12, bedrock: 0.045, gas: 0.008, lava: 0, fuel: 0.0045, crate: 0,
        tiles: [['spore', 0.025], ['acid', 0.014], ['crate-verdance', 0.004]],
        ores: [['emerald', 0.035], ['gold', 0.03]], critters: [['crawler', 4], ['burrower', 3]], critterCount: 6, fossils: [] },
    ],
    core: { hp: 35000, w: 8, h: 4, shards: 5 },
    artifacts: ['spore-chalice', 'green-tablet', 'drone-queen', 'bark-mask'],
    ambient: { root: 49, mode: 'dorian', wave: 'triangle', drift: 0.12 }, // G1, humid and wobbly
  },
  {
    id: 'pyre', name: 'Pyre', blurb: 'A molten world where the rock still glows.',
    intro: 'Pyre. The last core. Lava on every side and eels that swim in it. The shelf at 104 m needs a Core Bit.',
    inks: { a: '#f15060', b: '#ffe800', paper: '#f7e8d2', dark: '#2a1618' }, // Bright Red + Yellow
    depth: 210, scale: 30, droneScale: 5, danger: 5, drain: 2.2, gateTier: 4, needTier: 4,
    shelf: { at: 52, rows: 2, tile: 'bedrock-4', gaps: 1 },
    bands: [
      { name: 'Ash Fields', from: 0, to: 52, dirt: 'dirt-pyre-1', rockTile: 'rock-pyre', bedrockTile: 'bedrock-4', rock: 0.06, bedrock: 0.012, gas: 0.012, lava: 0.012, fuel: 0.0045, crate: 0,
        tiles: [['crate-pyre', 0.005]],
        ores: [['ruby', 0.06], ['obsidian', 0.018]], critters: [['fireworm', 1]], critterCount: 2, fossils: ['ember-ray'] },
      { name: 'Scoria Vents', from: 52, to: 105, dirt: 'dirt-pyre-2', rockTile: 'rock-pyre', bedrockTile: 'bedrock-4', rock: 0.09, bedrock: 0.025, gas: 0.016, lava: 0.025, fuel: 0.0045, crate: 0,
        tiles: [['crate-pyre', 0.004]],
        ores: [['ruby', 0.03], ['obsidian', 0.045], ['magmapearl', 0.012]], critters: [['fireworm', 1]], critterCount: 4, fossils: ['cinder-jaw'] },
      { name: 'Basalt Throat', from: 105, to: 158, dirt: 'dirt-pyre-3', rockTile: 'rock-pyre', bedrockTile: 'bedrock-4', rock: 0.1, bedrock: 0.035, gas: 0.02, lava: 0.035, fuel: 0.0045, crate: 0,
        tiles: [['crate-pyre', 0.004]],
        ores: [['obsidian', 0.035], ['magmapearl', 0.035], ['voidopal', 0.01]], critters: [['fireworm', 1]], critterCount: 5, fossils: ['furnace-titan'] },
      { name: 'Mantle Glass', from: 158, to: 210, dirt: 'dirt-pyre-4', rockTile: 'rock-pyre', bedrockTile: 'bedrock-4', rock: 0.12, bedrock: 0.045, gas: 0.024, lava: 0.045, fuel: 0.0045, crate: 0,
        tiles: [['crate-pyre', 0.004]],
        ores: [['magmapearl', 0.035], ['voidopal', 0.03]], critters: [['fireworm', 1]], critterCount: 6, fossils: [] },
    ],
    core: { hp: 110000, w: 10, h: 4, shards: 6 },
    artifacts: ['ember-crown', 'slag-saint', 'sun-engine', 'last-map'],
    ambient: { root: 41.2, mode: 'phrygian', wave: 'sawtooth', drift: 0.18 }, // E1, low rumble
  },
];
// Endless mode after the win: replay Pyre with core HP x ENDLESS.coreHp^n and shards ENDLESS.shards.
export const ENDLESS = { planet: 3, coreHp: 1.5, shards: 6 };

// ---------------------------------------------------------------------------------------------
// UPGRADE TREE. 8 branches = 8 columns (pos[0] = branch column), rows go down inside a branch.
// cost(level) = round(base * growth^level). requires = ids that must be level >= 1.
// ---------------------------------------------------------------------------------------------
export const BRANCHES = [
  { id: 'drill', name: 'Drill', icon: 'drill', color: 'a' },
  { id: 'fuel', name: 'Fuel', icon: 'fuel-tank', color: 'b' },
  { id: 'hull', name: 'Hull', icon: 'shield', color: 'a' },
  { id: 'cargo', name: 'Cargo', icon: 'cargo-crate', color: 'b' },
  { id: 'sensors', name: 'Sensors', icon: 'radar-sweep', color: 'a' },
  { id: 'utility', name: 'Utility', icon: 'dynamite', color: 'b' },
  { id: 'drones', name: 'Drones', icon: 'delivery-drone', color: 'a' },
  { id: 'market', name: 'Market', icon: 'trade', color: 'b' },
];

// extra: optional fields, e.g. { unlockPlanet: 1 } = only offered once you have reached that planet (0-based).
const U = (id, branch, pos, name, icon, desc, stat, per, mode, max, base, growth, requires = [], extra = {}) =>
  ({ id, branch, name, icon, desc, max, cost: { base, growth }, requires, stat, per, mode, pos, ...extra });

export const UPGRADES = [
  // DRILL (col 0): speed and core damage first, then the tier gates and the late speed line.
  // Speed lines compound ('pow'): "+25% per level" is exactly +25% drill speed on every level.
  U('drill-power', 'drill', [0, 0], 'Drill Bit', 'drill', 'Drill 25% faster per level.', 'drillPower', 0.25, 'pow', 10, 25, 2.0),
  U('core-breaker', 'drill', [0, 1], 'Core Breaker', 'hammer-drop', 'Cores take 15% more damage per level.', 'coreDmg', 0.15, 'pow', 12, 60, 1.9, ['drill-power']),
  U('diamond-bit', 'drill', [0, 2], 'Diamond Bit', 'diamond-hard', 'Drill tier 2: cuts Bedrock. Needed to pass the Glacies shelf.', 'drillTier', 1, 'add', 1, 900, 1, ['drill-power'], { unlockPlanet: 1 }),
  U('plasma-bit', 'drill', [0, 3], 'Plasma Bit', 'laser-blast', 'Drill tier 3: cuts Deep Bedrock. Needed to pass the Verdance shelf.', 'drillTier', 1, 'add', 1, 15000, 1, ['diamond-bit'], { unlockPlanet: 2 }),
  U('harmonic-drill', 'drill', [0, 4], 'Harmonic Drill', 'cogsplosion', 'Another 10% drill speed per level, on top of Drill Bit.', 'drillPower', 0.1, 'pow', 6, 5000, 2.0, ['plasma-bit']),
  U('core-bit', 'drill', [0, 5], 'Core Bit', 'needle-drill', 'Drill tier 4: cuts Mantle Bedrock. Needed to pass the Pyre shelf.', 'drillTier', 1, 'add', 1, 150000, 1, ['plasma-bit'], { unlockPlanet: 3 }),
  // FUEL (col 1). The tank holds fuel units: you burn fuelDrain per second, plus drillFuel per second while drilling.
  U('fuel-tank', 'fuel', [1, 0], 'Fuel Tank', 'fuel-tank', '+10 fuel per level.', 'fuelMax', 10, 'add', 8, 20, 1.75),
  U('fuel-injector', 'fuel', [1, 1], 'Fuel Injector', 'gas-pump', 'The engine burns 10% less fuel per level, idle and drilling.', 'fuelDrain', -0.1, 'pow', 3, 60, 2.2, ['fuel-tank'],
    { also: [{ stat: 'drillFuel', per: -0.1, mode: 'pow' }] }),
  U('cell-adapter', 'fuel', [1, 2], 'Cell Adapter', 'battery-pack', 'Fuel cells give +15% fuel per level.', 'fuelCellBonus', 0.15, 'add', 6, 80, 1.7, ['fuel-tank']),
  U('idle-governor', 'fuel', [1, 3], 'Bit Governor', 'cog', 'Drilling burns 20% less extra fuel per level.', 'drillFuel', -0.2, 'pow', 4, 200, 1.9, ['fuel-injector']),
  U('reserve-tank', 'fuel', [1, 4], 'Reserve Tank', 'jerrycan', 'Once per dive, refill 10 fuel per level when the tank runs dry.', 'reserveFuel', 10, 'add', 3, 400, 2.2, ['idle-governor']),
  // HULL (col 2)
  U('hull-plating', 'hull', [2, 0], 'Hull Plating', 'layered-armor', '+25 hull per level.', 'hullMax', 25, 'add', 15, 30, 1.7),
  U('gas-filter', 'hull', [2, 1], 'Gas Filter', 'gas-mask', 'Blocks 10% of gas and spore damage per level.', 'gasFilter', 0.1, 'add', 8, 50, 1.55, ['hull-plating']),
  U('critter-armor', 'hull', [2, 2], 'Spiked Skirt', 'spiked-armor', 'Blocks 10% of critter damage per level.', 'armor', 0.1, 'add', 8, 300, 1.6, ['gas-filter']),
  U('heat-shield', 'hull', [2, 3], 'Heat Shield', 'fire-shield', 'Blocks 10% of lava and acid heat per level.', 'heatShield', 0.1, 'add', 9, 1500, 1.8, ['critter-armor']),
  // CARGO (col 3)
  U('cargo-bay', 'cargo', [3, 0], 'Cargo Bay', 'cargo-crate', '+4 ore slots per level.', 'cargoMax', 4, 'add', 16, 20, 1.72),
  U('compactor', 'cargo', [3, 1], 'Ore Compactor', 'anvil-impact', '+8% ore slots per level (after Cargo Bay).', 'cargoMax', 0.08, 'mul', 6, 250, 1.8, ['cargo-bay']),
  U('wreck-insurance', 'cargo', [3, 2], 'Wreck Insurance', 'receive-money', 'Keep 10% more cargo per level when wrecked (from 50%).', 'wreckKeep', 0.1, 'add', 4, 150, 1.9, ['cargo-bay']),
  U('reserve-winch', 'cargo', [3, 3], 'Reserve Winch', 'pulley-hook', 'A dry tank costs 10% less cargo per level (from 30%).', 'fuelLoss', -0.1, 'add', 2, 120, 2.5, ['cargo-bay']),
  // SENSORS (col 4)
  U('radar', 'sensors', [4, 0], 'Radar Range', 'radar-sweep', '+1 cell of radar per level.', 'radar', 1, 'add', 6, 40, 1.9),
  U('ore-scanner', 'sensors', [4, 1], 'Ore Scanner', 'radar-dish', 'See ores 2 cells further than radar per level.', 'oreSense', 2, 'add', 4, 120, 1.8, ['radar']),
  U('artifact-sense', 'sensors', [4, 2], 'Relic Sense', 'crystal-eye', 'Reveal artifacts and fossils within 6 cells per level.', 'artifactSense', 6, 'add', 3, 400, 2.2, ['ore-scanner']),
  // UTILITY (col 5)
  U('bombs', 'utility', [5, 0], 'Charges', 'dynamite', '+1 bomb per dive (3x3 blast, clears bedrock).', 'bombs', 1, 'add', 6, 60, 1.6),
  U('bomb-radius', 'utility', [5, 1], 'Shaped Charge', 'cluster-bomb', 'Bomb blast +1 cell radius (5x5, then 7x7).', 'bombRadius', 1, 'add', 2, 600, 4, ['bombs']),
  U('thrusters', 'utility', [5, 2], 'Thrusters', 'rocket-thruster', 'Move through open tunnels 6% faster per level.', 'moveTime', -0.06, 'pow', 8, 90, 1.75, ['bombs']),
  U('auto-repair', 'utility', [5, 3], 'Repair Arm', 'spanner', 'Repair 0.5 hull per second per level while diving.', 'hullRegen', 0.5, 'add', 6, 500, 1.8, ['thrusters']),
  // DRONES (col 6): idle income from best depth. The shop shows the exact +$/s (game.droneRateIf).
  U('drone-bay', 'drones', [6, 0], 'Drone Bay', 'delivery-drone', '+1 mining drone (max 8). Each earns from your best depth on this planet, even offline.', 'drones', 1, 'add', 8, 150, 2.2),
  U('drone-chip', 'drones', [6, 1], 'Drone Chip', 'processor', 'Drones earn 15% more per level.', 'droneRate', 0.15, 'pow', 8, 300, 2.1, ['drone-bay']),
  U('drone-uplink', 'drones', [6, 2], 'Uplink Mast', 'aerial-signal', 'Offline drone income cap +1 hour per level (from 2).', 'idleCap', 1, 'add', 4, 600, 2, ['drone-chip']),
  // MARKET (col 7)
  U('market-value', 'market', [7, 0], 'Ore Broker', 'trade', 'Ore sells for +10% per level.', 'oreMult', 0.1, 'add', 15, 50, 1.85),
  U('crate-bonus', 'market', [7, 1], 'Salvage Rights', 'open-treasure-chest', 'Supply crates pay +25% per level.', 'crateBonus', 0.25, 'add', 8, 70, 1.7, ['market-value']),
  U('bounty', 'market', [7, 2], 'Pest Bounty', 'wanted-reward', 'Critter bounties +25% per level.', 'bounty', 0.25, 'add', 6, 400, 1.7, ['crate-bonus']),
  U('appraiser', 'market', [7, 3], 'Appraiser', 'magnifying-glass', 'Fossils pay +25% per level.', 'fossilBonus', 0.25, 'add', 6, 300, 1.8, ['crate-bonus']),
];

// ---------------------------------------------------------------------------------------------
// CORE TECH perks: paid in Core Shards, permanent. cost(level) = perk.cost * (level + 1)  (see perkCost).
// Shards: 3 + 4 + 5 + 6 = 18 before the win, then ENDLESS.shards per endless core.
// ---------------------------------------------------------------------------------------------
export const PERKS = [
  { id: 'resonant-bit', name: 'Resonant Bit', icon: 'gears', desc: 'Drill 15% faster per level, forever.', cost: 1, max: 4, stat: 'drillPower', per: 0.15, mode: 'pow' },
  { id: 'deep-tanks', name: 'Deep Tanks', icon: 'chemical-tank', desc: '+10% fuel capacity per level, forever.', cost: 1, max: 3, stat: 'fuelMax', per: 0.1, mode: 'mul' },
  { id: 'ablative-hull', name: 'Ablative Hull', icon: 'energy-shield', desc: '+30% hull per level.', cost: 1, max: 3, stat: 'hullMax', per: 0.3, mode: 'mul' },
  { id: 'ore-magnet', name: 'Ore Magnet', icon: 'magnet', desc: 'Ore sells for +20% per level.', cost: 2, max: 4, stat: 'oreMult', per: 0.2, mode: 'mul' },
  { id: 'fold-space', name: 'Folded Hold', icon: 'knapsack', desc: '+25% cargo slots per level.', cost: 1, max: 4, stat: 'cargoMax', per: 0.25, mode: 'mul' },
  { id: 'drone-swarm', name: 'Drone Swarm', icon: 'nano-bot', desc: '+1 drone per level, forever.', cost: 1, max: 3, stat: 'drones', per: 1, mode: 'add' },
  { id: 'core-lance', name: 'Core Lance', icon: 'atom-core', desc: 'Cores take 25% more damage per level.', cost: 2, max: 4, stat: 'coreDmg', per: 0.25, mode: 'pow' },
  { id: 'quick-winch', name: 'Quick Winch', icon: 'rocket-flight', desc: 'Move through tunnels 10% faster per level, forever.', cost: 1, max: 3, stat: 'moveTime', per: -0.1, mode: 'pow' },
];

// ---------------------------------------------------------------------------------------------
// ARTIFACTS: one of a kind, a permanent bonus at level 1. band = where it is buried (0..3).
// ---------------------------------------------------------------------------------------------
export const ARTIFACTS = [
  // Ferrum
  { id: 'tuning-fork', name: 'Singing Fork', icon: 'crystal-wand', planet: 0, band: 0, stat: 'drillPower', per: 0.1, mode: 'mul',
    lore: 'A two-pronged rod that hums when held near stone. Your bit learns the note and bites 10% faster.' },
  { id: 'surveyor-lens', name: 'Surveyor Lens', icon: 'crystal-ball', planet: 0, band: 1, stat: 'radar', per: 1, mode: 'add',
    lore: 'A glass ball ground by someone patient. Through it the rock looks thinner. +1 radar.' },
  { id: 'rust-idol', name: 'Rust Idol', icon: 'totem-head', planet: 0, band: 2, stat: 'oreMult', per: 0.1, mode: 'add',
    lore: 'A squat figure cast in iron and left to rot on purpose. Traders on the surface pay more to whoever owns it. +10% ore value.' },
  { id: 'iron-heart', name: 'Iron Heart', icon: 'mineral-heart', planet: 0, band: 3, stat: 'fuelMax', per: 20, mode: 'add',
    lore: 'A fist of magnetite that beats once a minute. Strapped to the tank it keeps the fuel warm. +20 s fuel.' },
  // Glacies
  { id: 'snow-lantern', name: 'Snow Lantern', icon: 'crystal-shrine', planet: 1, band: 0, stat: 'gasFilter', per: 0.15, mode: 'add',
    lore: 'A lamp carved from ice that never melts. Its cold flame eats bad air. Blocks 15% gas.' },
  { id: 'hollow-bell', name: 'Hollow Bell', icon: 'ringing-bell', planet: 1, band: 1, stat: 'cargoMax', per: 6, mode: 'add',
    lore: 'Struck once, it rings for an hour and the hold seems to get roomier. +6 cargo.' },
  { id: 'violet-compass', name: 'Violet Compass', icon: 'compass', planet: 1, band: 2, stat: 'bombs', per: 1, mode: 'add',
    lore: 'The needle points at weak places in the world. You keep one charge ready for them. +1 bomb.' },
  { id: 'thaw-seed', name: 'Thaw Seed', icon: 'cosmic-egg', planet: 1, band: 3, stat: 'crateBonus', per: 0.3, mode: 'add',
    lore: 'A warm egg-shaped stone. Frozen supply crates open themselves near it. +30% crate credits.' },
  // Verdance
  { id: 'spore-chalice', name: 'Spore Chalice', icon: 'jeweled-chalice', planet: 2, band: 0, stat: 'armor', per: 0.15, mode: 'add',
    lore: 'A cup of grown wood, still slightly alive. Critters smell it on the hull and bite softer. Blocks 15% critter damage.' },
  { id: 'green-tablet', name: 'Green Tablet', icon: 'stone-tablet', planet: 2, band: 1, stat: 'fuelCellBonus', per: 0.3, mode: 'add',
    lore: 'A slab covered in tiny repeating marks, like a recipe written a thousand times. Fuel cells burn richer. +30% cell fuel.' },
  { id: 'drone-queen', name: 'Hive Seed', icon: 'gem-pendant', planet: 2, band: 2, stat: 'drones', per: 1, mode: 'add',
    lore: 'A pendant that pulses with a slow green light. Drones gather around it and one more joins the swarm. +1 drone.' },
  { id: 'bark-mask', name: 'Bark Mask', icon: 'tribal-mask', planet: 2, band: 3, stat: 'hullMax', per: 30, mode: 'add',
    lore: 'A face grown from tree rings. Bolted to the prow, it takes the knocks first. +30 hull.' },
  // Pyre
  { id: 'ember-crown', name: 'Ember Crown', icon: 'sundial', planet: 3, band: 0, stat: 'heatShield', per: 0.2, mode: 'add',
    lore: 'A ring of fused glass that casts a shadow even in the dark. Heat bends away from it. Blocks 20% heat.' },
  { id: 'slag-saint', name: 'Slag Saint', icon: 'stone-bust', planet: 3, band: 1, stat: 'coreDmg', per: 0.3, mode: 'add',
    lore: 'A bust of no one, poured from cooled slag. It stares at the core with real dislike. +30% core damage.' },
  { id: 'sun-engine', name: 'Sun Engine', icon: 'atom-core', planet: 3, band: 2, stat: 'droneRate', per: 0.25, mode: 'mul',
    lore: 'A sealed sphere with a small star inside, ticking. Drones charge off it for free. +25% drone income.' },
  { id: 'last-map', name: 'Last Map', icon: 'ringed-planet', planet: 3, band: 3, stat: 'moveTime', per: -0.08, mode: 'mul',
    lore: 'A metal disc engraved with four worlds and a route between them. Somebody did this before you. Move 8% faster.' },
];

// ---------------------------------------------------------------------------------------------
// FOSSILS: codex entries, paid once (credits x fossilBonus). Three per planet.
// ---------------------------------------------------------------------------------------------
export const FOSSILS = [
  { id: 'rustshell', name: 'Rustshell', icon: 'ammonite-fossil', planet: 0, credits: 60,
    lore: 'A coiled shell turned to iron oxide. Ferrum had seas once, and they were red.' },
  { id: 'plate-crawler', name: 'Plate Crawler', icon: 'trilobite', planet: 0, credits: 75,
    lore: 'A segmented bottom-feeder with too many legs. It ate rust and died full.' },
  { id: 'coil-snail', name: 'Coil Snail', icon: 'nautilus-shell', planet: 0, credits: 90,
    lore: 'Its chambers are filled with quartz. Each one is a year it survived.' },
  { id: 'frost-skipper', name: 'Frost Skipper', icon: 'fishbone', planet: 1, credits: 300,
    lore: 'A thin fish that swam under the ice and froze mid-stroke. It still looks surprised.' },
  { id: 'glass-eel', name: 'Glass Eel', icon: 'spiral-shell', planet: 1, credits: 350,
    lore: 'A clear-bodied grazer that curled up to sleep through a winter that never ended.' },
  { id: 'tusk-mole', name: 'Tusk Mole', icon: 'condylura-skull', planet: 1, credits: 420,
    lore: 'A digger with a star of feelers on its snout. It tunnelled the same ice you do.' },
  { id: 'canopy-glider', name: 'Canopy Glider', icon: 'archaeopteryx-fossil', planet: 2, credits: 1300,
    lore: 'A feathered thing that rode spore winds between giant caps. Its wings span a whole cell.' },
  { id: 'root-egg', name: 'Root Egg', icon: 'dinosaur-egg', planet: 2, credits: 1500,
    lore: 'Laid in a tangle of roots that grew straight through it. Whatever was inside became the forest.' },
  { id: 'whorl-shell', name: 'Whorl Shell', icon: 'swirled-shell', planet: 2, credits: 1800,
    lore: 'A spiral house for something soft and patient. Mycelium threads still run along its ridges.' },
  { id: 'ember-ray', name: 'Ember Ray', icon: 'pelvis-bone', planet: 3, credits: 6000,
    lore: 'Hip bones of a flat swimmer that lived in lava lakes and basked on cooling crusts.' },
  { id: 'cinder-jaw', name: 'Cinder Jaw', icon: 'jawbone', planet: 3, credits: 7000,
    lore: 'A jaw with teeth of black glass. It chewed rock, and the rock lost.' },
  { id: 'furnace-titan', name: 'Furnace Titan', icon: 'sauropod-skeleton', planet: 3, credits: 8500,
    lore: 'A long-necked giant sealed in basalt mid-stride. The heat of the world was its sunlight.' },
];

// ---------------------------------------------------------------------------------------------
// CRITTERS. hp = drill-seconds at drillPower 1 and dmg = hull per hit, both x planet.danger (armor blocks dmg).
//  speed = cells per second while hunting (x0.3 while wandering), hitCooldown = seconds between hits,
//  bounty = credits (x bounty stat; NOT scaled by planet, so each critter's bounty fits the world it lives on),
//  sense = cells at which it hunts the pod, through = tile kinds it tunnels through [dirt, empty].
// ---------------------------------------------------------------------------------------------
export const CRITTERS = {
  burrower: { name: 'Burrow Worm', icon: 'leeching-worm', hp: 2.5, speed: 1.2, dmg: 8, hitCooldown: 1, bounty: 50, sense: 6,
    lore: 'A blind ring-mouthed worm that follows vibration. Your drill is the loudest thing it has ever heard.' },
  mite: { name: 'Rime Mite', icon: 'mite-alt', hp: 1.5, speed: 2.0, dmg: 5, hitCooldown: 0.8, bounty: 70, sense: 5, through: ['dirt', 'empty', 'ice'],
    lore: 'Small, fast and fond of warm metal. It chews through refrozen ice as if it were snow.' },
  crawler: { name: 'Spore Crawler', icon: 'snail', hp: 4, speed: 0.8, dmg: 9, hitCooldown: 1.2, bounty: 450, sense: 7,
    lore: 'A shelled grazer that carries a spore garden on its back and bites anything that is not a mushroom.' },
  fireworm: { name: 'Magma Eel', icon: 'eel', hp: 8, speed: 1.6, dmg: 14, hitCooldown: 1, bounty: 1200, sense: 8,
    lore: 'It swims through molten rock as if it were water, and through your hull as if it were rock.' },
};

// ---------------------------------------------------------------------------------------------
// FACING: which way each vehicle or creature icon points as drawn in the pack.
// left | right | up | down | front, plus diagonals (down-right, down-left, up-right, up-left) for turnAngle.
// Checked by eye on rendered PNGs of each icon (2026-12-16 contact sheet).
// Critters: mirror with mustFlip(facing, want) so they face the pod. Pod: rotate with turnAngle(facing, dir).
// ---------------------------------------------------------------------------------------------
export const FACING = {
  drill: 'down-right',      // the pod: conical bit, wide end top-left, tip at bottom-right
  'leeching-worm': 'right', // ring mouth at the right end of an S body
  'mite-alt': 'front',      // seen from the front, two big eyes: never flip
  snail: 'right',           // eye stalks on the right
  eel: 'right',             // head and eye at top-right
};
// The player's drill pod. Draw ICONS[POD.icon] rotated by turnAngle(POD.facing, pod.dir) so the tip leads.
// The 'drill' icon is a drill bit seen side-on, tip pointing down-right at 45 degrees.
export const POD = { icon: 'drill', facing: 'down-right' };

// ---------------------------------------------------------------------------------------------
// TEXT
// ---------------------------------------------------------------------------------------------
export const TEXT = {
  title: 'Core Sample',
  titleBlurb: 'Drill a hostile planet down to its core, one dive at a time. Sell the haul, upgrade the rig, crack the core, launch to the next world.',
  tips: [
    'Run the tank dry and the emergency winch drops 30% of your cargo, the cheapest first. Press E in time and you keep it all.',
    'Wreck the hull and you lose half the cargo. Surface early when it gets ugly.',
    'Ores and hazards only show inside your radar. Dig wide, not just deep.',
    'Grey hard rock is always drillable, just slow. Go around if fuel is tight.',
    'Dark striped BEDROCK cannot be drilled on Ferrum: it needs a Diamond Bit. Go around it, or blow it up with a bomb (Charges).',
    'Gas pockets explode when drilled. A Gas Filter takes the sting out.',
    'You can drill up too, at half speed. Your old shafts stay open between dives: drop straight down them.',
    'Cores keep their damage between dives. Every scratch counts.',
    'Fuel cells refill the tank. A Cell Adapter makes each one worth more.',
    'Supply crates pay credits on the spot, cargo space or not.',
    'Drones earn from your best depth, even while the game is closed (up to 2 hours).',
    'Each planet pays about six times more than the last.',
    'Fossils pay once and fill the codex. Artifacts are permanent bonuses.',
    'Relic Sense shows artifacts and fossils from far away.',
    'Worms hunt by vibration. Drill into one to collect the bounty.',
    'Ice on Glacies refreezes behind you. Do not dawdle in a tunnel you need.',
    'Lava never cools. Standing next to it cooks the hull unless you have a Heat Shield.',
    'Acid pools on Verdance burn like lava. The Heat Shield works on both.',
    'Cracking a core pays Core Shards. Spend them on Core Tech: it never resets.',
    'Each bedrock shelf has a gap somewhere. The right bit is still faster.',
    'Cargo full? Stop chasing copper and go deeper for something worth the slot.',
    'Press E to surface any time. Space drops a bomb.',
    'The Ore Broker pays off on every single piece you ever sell.',
    'A deeper record makes every drone on that planet earn more.',
    'The planet remembers: mined-out cells stay empty, and fresh ore shows up only in ground you have not dug.',
  ],
  planetIntro: PLANETS.map((p) => p.intro),
  crackTitle: 'CORE CRACKED',
  crackText: 'The core splits open and the shards are yours. The launch pad is fuelled.',
  launchText: 'Launch to the next world. Your rig, credits and Core Tech come with you.',
  winTitle: 'FOUR CORES',
  winText: 'Pyre splits open, the last core of the route. Four worlds sampled to the centre, and the rig still runs. Keep drilling: endless cores grow tougher and pay shards every time.',
  wreckText: 'Hull breached. The winch drags what is left of the pod home.',
  fuelText: 'Tank dry. The emergency winch hauls you up and drops the cheapest 30% of the cargo on the way.',
  surfaceText: 'Back on the surface with the haul.',
  offlineText: 'Your drones kept digging while you were away.',
  credits: 'Icons by Lorc, Delapouite and contributors at game-icons.net (CC BY 3.0). Fonts: Archivo Black and Space Mono (SIL Open Font License). Made with plain JavaScript and WebAudio.',
};

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------
// Cost of the next level of an upgrade at its current level.
export const levelCost = (cost, level) => Math.round(cost.base * Math.pow(cost.growth, level));

// Cost in shards of the next level of a perk (Infinity at max).
export const perkCost = (perk, level) => (level >= (perk.max ?? 1) ? Infinity : perk.cost * (level + 1));

// Effective stats from upgrade levels, perk levels and found artifact ids. Adds first, then muls, then pows, then clamps.
// Systems may use this or their own; it follows the rule written above BASE_STATS.
export function computeStats(upgrades = {}, perks = {}, artifacts = []) {
  const mods = [];
  const push = (src, lvl) => { if (lvl > 0) { mods.push({ ...src, lvl }); for (const a of src.also || []) mods.push({ ...a, lvl }); } };
  for (const u of UPGRADES) push(u, upgrades[u.id] || 0);
  for (const p of PERKS) push(p, perks[p.id] || 0);
  for (const a of ARTIFACTS) push(a, artifacts.includes(a.id) ? 1 : 0);
  const s = { ...BASE_STATS };
  for (const m of mods) if (m.mode === 'add') s[m.stat] += m.per * m.lvl;
  for (const m of mods) if (m.mode === 'mul') s[m.stat] *= Math.max(0.05, 1 + m.per * m.lvl);
  for (const m of mods) if (m.mode === 'pow') s[m.stat] *= Math.pow(Math.max(0.05, 1 + m.per), m.lvl);
  for (const k of FRACTION_STATS) s[k] = Math.min(FRACTION_CAP, Math.max(0, s[k]));
  s.cargoMax = Math.round(s.cargoMax); // round, not floor: +8% of 12 slots must still add one
  return s;
}

// True when a sprite drawn facing `facing` must be mirrored horizontally to face `want` (left/right only).
export function mustFlip(facing, want) {
  return (facing === 'left' || facing === 'right') && (want === 'left' || want === 'right') && facing !== want;
}

// Rotation in radians (canvas, clockwise positive) that turns an icon pointing `facing` to point `want`.
const ANG = {
  right: 0, 'down-right': Math.PI / 4, down: Math.PI / 2, 'down-left': (3 * Math.PI) / 4,
  left: Math.PI, 'up-left': (-3 * Math.PI) / 4, up: -Math.PI / 2, 'up-right': -Math.PI / 4,
};
export function turnAngle(facing, want) {
  if (!(facing in ANG) || !(want in ANG)) return 0;
  return ANG[want] - ANG[facing];
}
