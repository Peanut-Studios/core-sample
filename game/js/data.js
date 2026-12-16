// All tuning and content for Core Sample. Pure data + tiny helpers, no DOM.
// SKELETON written by the lead: the content owner expands it (see docs/ARCHITECTURE.md).

export const WORLD = {
  cols: 24,
  cell: 20,
  surfaceRows: 3,
  step: 1 / 60,
  coreRows: 6, // rows of the core chamber below the last band
  metresPerRow: 2,
};

export const INKS = { paper: '#f2ead8', black: '#1d1a24' };

export const BASE_STATS = {
  drillPower: 1,     // cells: drill time = hard / drillPower
  drillTier: 1,      // bedrock needs tier >= tile.tier
  fuelMax: 60,       // seconds of fuel at fuelDrain 1
  fuelDrain: 1,      // fuel per second
  drillFuel: 0.4,    // extra fuel per second while drilling
  hullMax: 60,
  cargoMax: 12,      // ore pieces
  moveTime: 0.14,    // seconds per cell when moving through empty space
  radar: 3,          // reveal radius in cells
  bombs: 0,          // bombs per dive
  bombRadius: 1,     // 1 = 3x3
  heatShield: 0,     // 0..1 fraction of heat damage blocked
  gasFilter: 0,      // 0..1 fraction of gas damage blocked
  armor: 0,          // 0..1 fraction of critter damage blocked
  oreMult: 1,        // sell value multiplier
  coreDmg: 1,        // multiplier on core damage
  drones: 0,         // number of drones
  droneRate: 0.02,   // credits per second per drone per metre of best depth on the current planet
  bounty: 1,         // critter bounty multiplier
  fuelCellBonus: 1,  // fuel cell multiplier
  crateBonus: 1,
  wreckKeep: 0.5,    // fraction of cargo kept on a wreck
};

export const TILES = {
  empty: { kind: 'empty' },
  'dirt-ferrum-1': { kind: 'dirt', name: 'Rust Soil', hard: 0.35, ink: 'a', shade: 0.18 },
  'dirt-ferrum-2': { kind: 'dirt', name: 'Iron Clay', hard: 0.5, ink: 'a', shade: 0.32 },
  'dirt-ferrum-3': { kind: 'dirt', name: 'Red Shale', hard: 0.7, ink: 'b', shade: 0.25 },
  'dirt-ferrum-4': { kind: 'dirt', name: 'Magnetite Bed', hard: 0.9, ink: 'b', shade: 0.4 },
  rock: { kind: 'rock', name: 'Hard Rock', hard: 1.8, icon: 'rock' },
  bedrock: { kind: 'bedrock', name: 'Bedrock', hard: 3.0, tier: 2, icon: 'stone-block' },
  gas: { kind: 'gas', name: 'Gas Pocket', hard: 0.4, dmg: 22, icon: 'poison-gas' },
  lava: { kind: 'lava', name: 'Lava', hard: Infinity, heat: 10, icon: 'lava' },
  fuel: { kind: 'fuel', name: 'Fuel Cell', hard: 0.4, fuel: 20, icon: 'fuel-tank' },
  crate: { kind: 'crate', name: 'Supply Crate', hard: 0.4, credits: [15, 45], icon: 'wooden-crate' },
  copper: { kind: 'ore', name: 'Copper', hard: 0.6, value: 3, icon: 'ore', ink: 'a' },
  iron: { kind: 'ore', name: 'Iron', hard: 0.8, value: 6, icon: 'minerals', ink: 'b' },
  quartz: { kind: 'ore', name: 'Quartz', hard: 0.9, value: 11, icon: 'crystal-cluster', ink: 'a' },
  silver: { kind: 'ore', name: 'Silver', hard: 1.1, value: 18, icon: 'gold-nuggets', ink: 'b' },
  artifact: { kind: 'artifact', name: 'Artifact', hard: 1.0, icon: 'glowing-artifact' },
  fossil: { kind: 'fossil', name: 'Fossil', hard: 0.8, icon: 'ammonite-fossil' },
  core: { kind: 'core', name: 'Planet Core', hard: 1.0, icon: 'planet-core' },
};
export const TILE_IDS = Object.keys(TILES);
export const TILE_INDEX = Object.fromEntries(TILE_IDS.map((id, i) => [id, i]));
export const ORES = TILE_IDS.filter((id) => TILES[id].kind === 'ore').sort((a, b) => TILES[a].value - TILES[b].value);

export const PLANETS = [
  {
    id: 'ferrum', name: 'Ferrum', blurb: 'A rust-red rock with an iron heart.',
    inks: { a: '#ff48b0', b: '#0078bf', paper: '#f4ead6', dark: '#1d1a24' },
    depth: 120,
    bands: [
      { name: 'Rust Crust', from: 0, to: 30, dirt: 'dirt-ferrum-1', rock: 0.05, bedrock: 0, gas: 0.006, lava: 0, fuel: 0.006, crate: 0.004,
        ores: [['copper', 0.06], ['iron', 0.015]], critters: [], fossils: [] },
      { name: 'Iron Clay', from: 30, to: 60, dirt: 'dirt-ferrum-2', rock: 0.08, bedrock: 0, gas: 0.012, lava: 0, fuel: 0.006, crate: 0.004,
        ores: [['copper', 0.04], ['iron', 0.04], ['quartz', 0.012]], critters: [], fossils: [] },
      { name: 'Red Shale', from: 60, to: 90, dirt: 'dirt-ferrum-3', rock: 0.1, bedrock: 0.02, gas: 0.016, lava: 0, fuel: 0.006, crate: 0.004,
        ores: [['iron', 0.04], ['quartz', 0.03], ['silver', 0.01]], critters: [], fossils: [] },
      { name: 'Magnetite Bed', from: 90, to: 120, dirt: 'dirt-ferrum-4', rock: 0.12, bedrock: 0.04, gas: 0.02, lava: 0, fuel: 0.007, crate: 0.004,
        ores: [['quartz', 0.03], ['silver', 0.03]], critters: [], fossils: [] },
    ],
    core: { hp: 300, w: 6, h: 3, shards: 3 },
    artifacts: [],
    ambient: { root: 55, mode: 'minor' },
  },
];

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

export const UPGRADES = [
  { id: 'drill-power', branch: 'drill', name: 'Drill Bit', icon: 'drill', desc: 'Drill 25% faster per level.',
    max: 12, cost: { base: 25, growth: 1.5 }, requires: [], stat: 'drillPower', per: 0.25, mode: 'mul', pos: [0, 0] },
  { id: 'fuel-tank', branch: 'fuel', name: 'Fuel Tank', icon: 'fuel-tank', desc: '+15 s of fuel per level.',
    max: 12, cost: { base: 20, growth: 1.45 }, requires: [], stat: 'fuelMax', per: 15, mode: 'add', pos: [1, 0] },
  { id: 'cargo-bay', branch: 'cargo', name: 'Cargo Bay', icon: 'cargo-crate', desc: '+6 ore slots per level.',
    max: 12, cost: { base: 20, growth: 1.45 }, requires: [], stat: 'cargoMax', per: 6, mode: 'add', pos: [3, 0] },
];

export const PERKS = [];
export const ARTIFACTS = [];
export const FOSSILS = [];
export const CRITTERS = {};

// Which way each vehicle or creature icon points as drawn in the pack: left|right|up|down|front.
// Check each by eye. The pod rotates so its drill points where it drills; worms face the pod.
export const FACING = {};

export const TEXT = { titleBlurb: 'Drill a hostile planet down to its core, one dive at a time.', tips: [] };

// Cost of the next level of an upgrade at its current level.
export const levelCost = (cost, level) => Math.round(cost.base * Math.pow(cost.growth, level));

// True when a sprite drawn facing `facing` must be mirrored horizontally to face `want` (left/right only).
export function mustFlip(facing, want) {
  return (facing === 'left' || facing === 'right') && (want === 'left' || want === 'right') && facing !== want;
}

// Rotation in radians that turns an icon pointing `facing` to point `want` (for up/down/left/right icons).
const ANG = { right: 0, down: Math.PI / 2, left: Math.PI, up: -Math.PI / 2 };
export function turnAngle(facing, want) {
  if (!(facing in ANG) || !(want in ANG)) return 0;
  return ANG[want] - ANG[facing];
}
