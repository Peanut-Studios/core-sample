// The rules of Core Sample. Pure logic: no DOM, runs in Node for the playtest.
// Contract: docs/ARCHITECTURE.md. Content lives in data.js; nothing here hardcodes
// content ids except generic tile kinds (empty, dirt, rock, bedrock, gas, lava, fuel,
// crate, ore, artifact, fossil, core).
import {
  WORLD, TILES, TILE_IDS, PLANETS, UPGRADES, PERKS, ARTIFACTS, FOSSILS, CRITTERS,
  BASE_STATS, levelCost,
} from './data.js';
import { makeRng } from './rng.js';

const TIDX = Object.fromEntries(TILE_IDS.map((id, i) => [id, i]));
const EMPTY = 0; // TILE_IDS[0] is 'empty'
const DIRS = { left: [-1, 0], right: [1, 0], down: [0, 1], up: [0, -1] };
const ENDLESS_GROWTH = 1.6; // endless cores: +60% HP per loop
const IDLE_CAP_S = 2 * 3600;
const FRACTION_STATS = ['heatShield', 'gasFilter', 'armor', 'shopDiscount'];
const INT_STATS = ['cargoMax', 'bombs', 'drones', 'drillTier', 'radar', 'bombRadius'];

const mpr = () => WORLD.metresPerRow ?? 2;
const coreRowsOf = (planet) => Math.max(WORLD.coreRows ?? 6, (planet.core?.h ?? 3) + 3);
const kindOf = (tileIdx) => TILES[TILE_IDS[tileIdx]]?.kind ?? 'empty';
const tileOf = (tileIdx) => TILES[TILE_IDS[tileIdx]] ?? TILES.empty;
// Firstmost tile id of a kind (so content can rename e.g. bedrock and it still works).
const firstOfKind = (kind) => TILE_IDS.find((id) => TILES[id].kind === kind);
const idxOf = (id, kindFallback) => {
  if (id && id in TIDX) return TIDX[id];
  const f = kindFallback && firstOfKind(kindFallback);
  return f ? TIDX[f] : -1;
};
// Entries of [id, prob] lists may also be plain ids (weight 1) or {id, p}.
const pairs = (list) => (list || []).map((e) => (Array.isArray(e) ? e : typeof e === 'string' ? [e, 1] : [e.id, e.p ?? e.w ?? 1]));

function hashSeed(a, b) {
  let h = (Math.imul(a >>> 0, 0x9e3779b1) ^ Math.imul((b + 0x7f4a7c15) >>> 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  return h || 1;
}

// Applies one {stat, per, mode} effect at a level to a stats object.
function applyEffect(s, eff, lvl, phase) {
  if (!eff || !eff.stat || !lvl) return;
  const mode = eff.mode || 'add';
  if (mode !== phase) return;
  const cur = s[eff.stat] ?? 0;
  if (mode === 'add') s[eff.stat] = cur + eff.per * lvl;
  else if (mode === 'mul') s[eff.stat] = (s[eff.stat] ?? 1) * (1 + eff.per * lvl);
  else if (mode === 'set') {
    const v = Array.isArray(eff.per) ? eff.per[Math.min(lvl, eff.per.length) - 1] : eff.per;
    s[eff.stat] = Math.max(cur, v);
  }
}
const effectsOf = (item) => (item.effects ? item.effects : item.stat ? [item] : []);

// ---------------------------------------------------------------- world generation

// Builds the grid for a dive. Deterministic for (planetIndex, seed, opts).
// opts: { coreHp, coreMax, skipArtifacts: [ids], skipFossils: [ids] }
export function buildWorld(planetIndex, seed, opts = {}) {
  const planet = PLANETS[planetIndex];
  const rng = makeRng(hashSeed(seed, planetIndex + 1));
  const cols = WORLD.cols;
  const S = WORLD.surfaceRows;
  const depth = planet.depth;
  const chamberRows = coreRowsOf(planet);
  const rows = S + depth + chamberRows;
  const N = cols * rows;
  const grid = new Uint16Array(N);
  const hp = new Float32Array(N).fill(1);
  const seen = new Uint8Array(N);
  const items = {}; // cell index -> artifact/fossil id
  const at = (x, y) => y * cols + x;
  const inb = (x, y) => x >= 0 && x < cols && y >= 0 && y < rows;
  const bandAt = (g) => planet.bands.find((b) => g >= b.from && g < b.to) || planet.bands[planet.bands.length - 1];
  const rockI = idxOf('rock', 'rock');
  const bedI = idxOf('bedrock', 'bedrock');
  const gasI = idxOf('gas', 'gas');
  const lavaI = idxOf('lava', 'lava');
  const fuelI = idxOf('fuel', 'fuel');
  const crateI = idxOf('crate', 'crate');
  const artI = idxOf('artifact', 'artifact');
  const fosI = idxOf('fossil', 'fossil');
  const coreI = idxOf('core', 'core');
  const startX = Math.floor(cols / 2);
  const dirtOf = (band) => idxOf(band.dirt, 'dirt');
  const isDirt = (i) => kindOf(grid[i]) === 'dirt';

  // 1. dirt per band
  for (let g = 0; g < depth; g++) {
    const d = dirtOf(bandAt(g));
    for (let x = 0; x < cols; x++) grid[at(x, S + g)] = d;
  }
  // Random dirt cell in a band (or anywhere in ground rows gFrom..gTo).
  const randCell = (gFrom, gTo) => [rng.int(0, cols - 1), S + rng.int(gFrom, Math.max(gFrom, gTo - 1))];
  const safeStart = (x, y) => y - S < 6 && Math.abs(x - startX) <= 3; // easy shaft near the surface

  for (const band of planet.bands) {
    const from = band.from, to = Math.min(band.to, depth);
    const cells = (to - from) * cols;
    if (cells <= 0) continue;
    const dI = dirtOf(band);
    const scatter = (tileI, prob, clump = 1, onlyDirt = true) => {
      if (tileI < 0 || !prob) return;
      const seeds = Math.round((prob * cells) / clump + rng.next() - 0.5);
      for (let n = 0; n < seeds; n++) {
        let [x, y] = randCell(from, to);
        const size = clump > 1 ? rng.int(1, clump * 2 - 1) : 1;
        for (let k = 0; k < size; k++) {
          if (inb(x, y) && y - S >= from && y - S < to && (!onlyDirt || grid[at(x, y)] === dI) && !safeStart(x, y)) grid[at(x, y)] = tileI;
          const [dx, dy] = rng.pick([[1, 0], [-1, 0], [0, 1], [0, -1]]);
          x += dx; y += dy;
        }
      }
    };
    scatter(rockI, band.rock, 3);
    scatter(bedI, band.bedrock, 2);
    scatter(gasI, band.gas, 1);
    scatter(fuelI, band.fuel, 1);
    scatter(crateI, band.crate, 1);
    for (const [id, p] of pairs(band.tiles)) scatter(idxOf(id), p, 1); // optional extra tiles (acid, ice...)
    // ore veins: small random-walk clusters, expected cells ~= p * cells
    for (const [id, p] of pairs(band.ores)) {
      const oI = idxOf(id);
      if (oI < 0) continue;
      const veins = Math.max(0, Math.round((p * cells) / 3 + rng.next() - 0.5));
      for (let v = 0; v < veins; v++) {
        let [x, y] = randCell(from, to);
        const size = rng.int(1, 5);
        for (let k = 0; k < size; k++) {
          if (inb(x, y) && y - S >= from && y - S < to) {
            const kd = kindOf(grid[at(x, y)]);
            if (kd === 'dirt' || kd === 'rock') grid[at(x, y)] = oI;
          }
          const [dx, dy] = rng.pick([[1, 0], [-1, 0], [0, 1], [0, -1], [1, 0], [-1, 0]]);
          x += dx; y += dy;
        }
      }
    }
    // lava lakes
    if (band.lava > 0 && lavaI >= 0) {
      const lakes = Math.max(1, Math.round((band.lava * cells) / 10));
      for (let n = 0; n < lakes; n++) {
        const w = rng.int(3, Math.min(8, cols - 6));
        const h = rng.int(1, 2);
        const cx = rng.int(1, cols - w - 1);
        const cy = S + rng.int(from + 1, Math.max(from + 1, to - h - 1));
        for (let yy = cy; yy < cy + h; yy++) {
          const inset = yy === cy + h - 1 && h > 1 ? 1 : 0;
          for (let xx = cx + inset; xx < cx + w - inset; xx++) {
            if (!inb(xx, yy) || safeStart(xx, yy)) continue;
            if (kindOf(grid[at(xx, yy)]) === 'core') continue;
            grid[at(xx, yy)] = lavaI;
          }
        }
        // a rock rim below the lake
        for (let xx = cx; xx < cx + w; xx++) if (inb(xx, cy + h) && isDirt(at(xx, cy + h)) && rng.next() < 0.6) grid[at(xx, cy + h)] = rockI;
      }
    }
  }

  // 2. the starting shaft: pure dirt plus a couple of easy ores so the first seconds pay
  const firstBand = planet.bands[0];
  const firstOres = pairs(firstBand.ores).map(([id]) => idxOf(id)).filter((i) => i >= 0);
  for (let g = 0; g < 5; g++) {
    for (let x = startX - 2; x <= startX + 2; x++) {
      if (!inb(x, S + g)) continue;
      const kd = kindOf(grid[at(x, S + g)]);
      if (kd !== 'dirt' && kd !== 'ore') grid[at(x, S + g)] = dirtOf(firstBand);
    }
  }
  if (firstOres.length) {
    for (let n = 0; n < 3; n++) grid[at(startX + rng.int(-2, 2), S + rng.int(1, 4))] = firstOres[0];
  }

  // 3. artifacts: one per unfound id, spread over the depth
  const artIds = (planet.artifacts || ARTIFACTS.filter((a) => a.planet === planetIndex).map((a) => a.id))
    .filter((id) => !(opts.skipArtifacts || []).includes(id));
  const placeSpecial = (tileI, id, gFrom, gTo) => {
    for (let tries = 0; tries < 40; tries++) {
      const [x, y] = randCell(Math.max(6, gFrom), Math.max(Math.max(6, gFrom) + 1, gTo));
      const i = at(x, y);
      const kd = kindOf(grid[i]);
      if (kd === 'dirt' || kd === 'rock') { grid[i] = tileI; items[i] = id; return true; }
    }
    return false;
  };
  if (artI >= 0) {
    const allArt = planet.artifacts?.length || artIds.length || 1;
    artIds.forEach((id) => {
      const k = (planet.artifacts || artIds).indexOf(id);
      const mid = Math.floor(((k + 0.5) / allArt) * depth);
      const span = Math.max(4, Math.floor(depth / allArt / 2));
      placeSpecial(artI, id, Math.max(0, mid - span), Math.min(depth, mid + span));
    });
  }
  // 4. fossils: rare; each unfound fossil of a band shows up in a dive with band.fossilChance (default 0.5)
  if (fosI >= 0) {
    for (const band of planet.bands) {
      for (const id of band.fossils || []) {
        if ((opts.skipFossils || []).includes(id)) continue;
        if (rng.next() < (band.fossilChance ?? 0.5)) placeSpecial(fosI, id, band.from, Math.min(band.to, depth));
      }
    }
  }

  // 5. core chamber: open cavern with the core blocks centered
  const chamberTop = S + depth;
  for (let y = chamberTop; y < rows; y++) for (let x = 0; x < cols; x++) grid[at(x, y)] = EMPTY;
  const core = planet.core || { w: 6, h: 3 };
  const coreCells = [];
  const coreX = Math.floor((cols - core.w) / 2);
  const coreY = chamberTop + Math.floor((chamberRows - core.h) / 2);
  const coreMax = opts.coreMax ?? core.hp;
  const coreHp = opts.coreHp ?? coreMax;
  if (coreHp > 0 && coreI >= 0) {
    for (let y = coreY; y < coreY + core.h; y++) {
      for (let x = coreX; x < coreX + core.w; x++) {
        grid[at(x, y)] = coreI;
        hp[at(x, y)] = Math.max(0, coreHp / coreMax);
        coreCells.push(at(x, y));
      }
    }
  }
  // a floor of bedrock-looking rock at the very bottom for the eye
  for (let x = 0; x < cols; x++) if (grid[at(x, rows - 1)] === EMPTY && bedI >= 0) grid[at(x, rows - 1)] = bedI;
  // and make the floor under/around the core passable: keep row rows-1 solid only (pod stops on it)

  // 6. reachability: sweep rows downward moving only down/left/right through passable cells.
  // Lava never passable; bedrock above tier 1 is impassable only on the first planet (deeper
  // planets gate with bedrock tiers on purpose, see planet.gateTier).
  const gateTier = planet.gateTier ?? (planetIndex === 0 ? 1 : Infinity);
  const passable = (i) => {
    const t = tileOf(grid[i]);
    if (t.kind === 'lava' || t.hard === Infinity) return false;
    if (t.kind === 'bedrock' && (t.tier ?? 2) > gateTier) return false;
    return true;
  };
  let reach = new Uint8Array(cols);
  reach[startX] = 1;
  for (let y = S; y < chamberTop + 1; y++) {
    const row = new Uint8Array(cols);
    for (let x = 0; x < cols; x++) if (reach[x] && passable(at(x, y))) row[x] = 1;
    if (!row.some(Boolean)) {
      // carve below a reachable cell of the row above
      const cands = [];
      for (let x = 0; x < cols; x++) if (reach[x]) cands.push(x);
      const x = cands.length ? rng.pick(cands) : startX;
      const g = Math.min(depth - 1, y - S);
      grid[at(x, y)] = y < chamberTop ? dirtOf(bandAt(g)) : EMPTY;
      row[x] = 1;
    }
    // spread sideways
    for (let x = 1; x < cols; x++) if (row[x - 1] && !row[x] && passable(at(x, y))) row[x] = 1;
    for (let x = cols - 2; x >= 0; x--) if (row[x + 1] && !row[x] && passable(at(x, y))) row[x] = 1;
    reach = row;
  }

  // 7. critters: bands that list critters get a few, away from the start
  const critters = [];
  let cid = 1;
  for (const band of planet.bands) {
    const types = pairs(band.critters).filter(([t]) => CRITTERS[t]);
    if (!types.length) continue;
    const from = Math.max(band.from, 10), to = Math.min(band.to, depth);
    if (to <= from) continue;
    const count = band.critterCount ?? Math.max(1, Math.round((to - from) * (band.critterRate ?? 0.08)));
    const totalW = types.reduce((a, [, w]) => a + w, 0);
    for (let n = 0; n < count; n++) {
      let r = rng.next() * totalW, type = types[0][0];
      for (const [t, w] of types) { r -= w; if (r <= 0) { type = t; break; } }
      for (let tries = 0; tries < 20; tries++) {
        const [x, y] = randCell(from, to);
        const i = at(x, y);
        if (!isDirt(i) && grid[i] !== EMPTY) continue;
        if (critters.some((c) => c.x === x && c.y === y)) continue;
        grid[i] = EMPTY;
        const def = CRITTERS[type];
        critters.push({ id: cid++, type, x, y, fx: x, fy: y, hp: def.hp ?? 1, maxHp: def.hp ?? 1, dir: 'left', acc: rng.next(), hitCd: 0 });
        break;
      }
    }
  }

  return { planet: planetIndex, seed, cols, rows, grid, hp, seen, items, critters, coreCells, startX, chamberTop, coreRect: { x: coreX, y: coreY, w: core.w, h: core.h } };
}

// ---------------------------------------------------------------- the game

const newMeta = () => ({
  planet: 0, credits: 0, shards: 0,
  upgrades: {}, perks: {}, artifacts: [], fossils: [],
  coreHp: PLANETS.map((p) => p.core.hp),
  coreMax: PLANETS.map((p) => p.core.hp),
  cracked: PLANETS.map(() => false),
  bestDepth: PLANETS.map(() => 0),
  dives: 0, totalDives: 0,
  stats: { oreMined: 0, creditsEarned: 0, cellsDrilled: 0, bombsUsed: 0, wrecks: 0, crittersKilled: 0, droneCredits: 0 },
  won: false, wonAtDives: 0, endless: 0,
  lastSeen: 0,
});

// Grows per-planet arrays when content adds planets after a save was made.
function fitMeta(m) {
  const base = newMeta();
  const out = { ...base, ...m, stats: { ...base.stats, ...(m.stats || {}) } };
  for (const k of ['coreHp', 'coreMax', 'cracked', 'bestDepth']) {
    const arr = Array.isArray(m[k]) ? m[k].slice(0, PLANETS.length) : [];
    while (arr.length < PLANETS.length) arr.push(base[k][arr.length]);
    out[k] = arr;
  }
  out.upgrades = { ...(m.upgrades || {}) };
  out.perks = { ...(m.perks || {}) };
  out.artifacts = [...(m.artifacts || [])];
  out.fossils = [...(m.fossils || [])];
  out.planet = Math.min(Math.max(0, out.planet | 0), PLANETS.length - 1);
  return out;
}

export class Game {
  constructor({ seed, save } = {}) {
    this.seed = (save?.seed ?? seed ?? Math.floor(Math.random() * 2 ** 31)) >>> 0 || 1;
    this.meta = fitMeta(save?.meta || {});
    this.phase = 'base';
    this.dive = null;
    this.lastDive = null; // the dive that just ended, for the scene to keep drawing
    this.lastHaul = null;
    this.events = [];
    this._mark = 0;
    this._droneAcc = 0;   // credits accrued but not yet paid (fractional)
    this._droneTimer = 0;
    this.input = null;
  }

  static fromJSON(obj) { return new Game({ save: obj }); }
  toJSON() { return { v: 1, seed: this.seed, meta: JSON.parse(JSON.stringify(this.meta)) }; }

  emit(type, data = {}) { this.events.push({ type, ...data }); }
  planet() { return PLANETS[this.meta.planet]; }

  // ------------------------------------------------------------ stats
  stats() {
    const s = { shopDiscount: 0, ...BASE_STATS };
    const sources = [];
    for (const u of UPGRADES) { const l = this.meta.upgrades[u.id] | 0; if (l) sources.push([u, l]); }
    for (const p of PERKS) { const l = this.meta.perks[p.id] | 0; if (l) sources.push([p, l]); }
    for (const id of this.meta.artifacts) { const a = ARTIFACTS.find((x) => x.id === id); if (a) sources.push([a, 1]); }
    for (const phase of ['add', 'mul', 'set']) for (const [item, l] of sources) for (const e of effectsOf(item)) applyEffect(s, e, l, phase);
    for (const k of FRACTION_STATS) if (k in s) s[k] = Math.min(0.9, Math.max(0, s[k]));
    for (const k of INT_STATS) if (k in s) s[k] = Math.floor(s[k] + 1e-9);
    s.moveTime = Math.max(0.04, s.moveTime);
    s.drillPower = Math.max(0.05, s.drillPower);
    return s;
  }

  // ------------------------------------------------------------ shop
  upgradeLevel(id) { return this.meta.upgrades[id] | 0; }
  upgradeDef(id) { return UPGRADES.find((u) => u.id === id); }
  isUnlocked(id) {
    const u = this.upgradeDef(id);
    if (!u) return false;
    if (u.unlockPlanet != null && this.reachedPlanet() < u.unlockPlanet) return false;
    return (u.requires || []).every((r) => !this.upgradeDef(r) || this.upgradeLevel(r) >= 1);
  }
  reachedPlanet() {
    let r = this.meta.planet;
    if (this.meta.won) r = PLANETS.length - 1;
    this.meta.cracked.forEach((c, i) => { if (c) r = Math.max(r, Math.min(PLANETS.length - 1, i + 1)); });
    return r;
  }
  upgradeCost(id) {
    const u = this.upgradeDef(id);
    if (!u) return Infinity;
    const l = this.upgradeLevel(id);
    if (l >= (u.max ?? 1)) return Infinity;
    return Math.max(1, Math.round(levelCost(u.cost, l) * (1 - this.stats().shopDiscount)));
  }
  canBuy(id) { return this.phase === 'base' && this.isUnlocked(id) && this.meta.credits >= this.upgradeCost(id); }
  buy(id) {
    if (!this.canBuy(id)) return false;
    this.meta.credits -= this.upgradeCost(id);
    this.meta.upgrades[id] = this.upgradeLevel(id) + 1;
    this.emit('buy', { id, level: this.meta.upgrades[id] });
    return true;
  }
  perkLevel(id) { return this.meta.perks[id] | 0; }
  perkCost(id) {
    const p = PERKS.find((x) => x.id === id);
    if (!p) return Infinity;
    const l = this.perkLevel(id);
    if (l >= (p.max ?? 1)) return Infinity;
    if (typeof p.cost === 'number') return p.cost * (l + 1);
    return levelCost(p.cost, l);
  }
  canBuyPerk(id) { return this.phase === 'base' && this.meta.shards >= this.perkCost(id); }
  buyPerk(id) {
    if (!this.canBuyPerk(id)) return false;
    this.meta.shards -= this.perkCost(id);
    this.meta.perks[id] = this.perkLevel(id) + 1;
    this.emit('perk', { id, level: this.meta.perks[id] });
    return true;
  }

  // ------------------------------------------------------------ drones
  droneRate() { // credits per second right now
    const s = this.stats();
    return s.drones * s.droneRate * (this.meta.bestDepth[this.meta.planet] || 0);
  }
  idleEarnings(nowMs) {
    const last = this.meta.lastSeen;
    this.meta.lastSeen = nowMs;
    if (!last || nowMs <= last) return 0;
    const secs = Math.min(IDLE_CAP_S, (nowMs - last) / 1000);
    const credits = Math.floor(this.droneRate() * secs);
    this.meta.credits += credits;
    this.meta.stats.droneCredits += credits;
    return credits;
  }
  touch(nowMs) { this.meta.lastSeen = nowMs; }

  // ------------------------------------------------------------ dives
  startDive() {
    if (this.phase !== 'base') return false;
    const m = this.meta;
    const p = m.planet;
    const s = this.stats();
    const seed = hashSeed(this.seed, m.totalDives + 1);
    const w = buildWorld(p, seed, { coreHp: m.coreHp[p], coreMax: m.coreMax[p], skipArtifacts: m.artifacts, skipFossils: m.fossils });
    const S = WORLD.surfaceRows;
    const y0 = S - 1;
    this.dive = {
      ...w,
      rng: makeRng(hashSeed(seed, 77)),
      pod: { x: w.startX, y: y0, fx: w.startX, fy: y0, dir: 'down', drilling: null, falling: false, move: null },
      fuel: s.fuelMax, fuelMax: s.fuelMax, hull: s.hullMax, hullMax: s.hullMax,
      cargo: {}, cargoCount: 0, cargoMax: s.cargoMax,
      bombs: s.bombs, time: 0, depth: 0, maxDepth: 0,
      coreHit: 0, coreMax: m.coreMax[p],
      found: { artifacts: [], fossils: [], crates: 0, fuelCells: 0, fossilCredits: 0 },
      bounty: 0, cells: 0, bombsUsed: 0, lost: {},
      over: false, reason: null,
      prevBest: m.bestDepth[p] || 0,
      flags: { lowFuel: false, lowHull: false, record: false },
      stats: s,
      _heatAcc: 0, _heatT: 0, _coreAcc: 0, _coreT: 0, _blocked: -1,
    };
    m.dives += 1;
    m.totalDives += 1;
    this.phase = 'dive';
    this.input = null;
    this.reveal();
    this.emit('dive-start', { planet: p });
    return true;
  }

  setInput(dir) { this.input = dir in DIRS ? dir : null; }

  idx(x, y) { return y * this.dive.cols + x; }
  inb(x, y) { return x >= 0 && x < this.dive.cols && y >= 0 && y < this.dive.rows; }
  tileAt(x, y) { return this.inb(x, y) ? TILE_IDS[this.dive.grid[this.idx(x, y)]] : null; }
  critterAt(x, y) { return this.dive.critters.find((c) => c.x === x && c.y === y) || null; }

  reveal() {
    const d = this.dive, { x, y } = d.pod, r = d.stats.radar;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy > r * r + r) continue;
      if (this.inb(x + dx, y + dy)) d.seen[this.idx(x + dx, y + dy)] = 1;
    }
  }

  surface() {
    if (this.phase !== 'dive' || !this.dive || this.dive.over) return false;
    this.endDive('surface');
    return true;
  }

  // ------------------------------------------------------------ step
  step(dt = WORLD.step) {
    this.events = this.events.slice(this._mark); // keep events that actions queued since the last step
    this.stepDrones(dt);
    if (this.phase === 'dive' && this.dive && !this.dive.over) this.stepDive(dt);
    this._mark = this.events.length;
  }

  stepDrones(dt) {
    const rate = this.droneRate();
    this._droneAcc += rate * dt;
    this._droneTimer += dt;
    if (this._droneTimer >= 1) {
      this._droneTimer -= 1;
      const c = Math.floor(this._droneAcc);
      if (c > 0) {
        this._droneAcc -= c;
        this.meta.credits += c;
        this.meta.stats.droneCredits += c;
        this.emit('drone-income', { credits: c });
      }
    }
  }

  stepDive(dt) {
    const d = this.dive, s = d.stats, pod = d.pod;
    this._dt = dt;
    d.time += dt;
    // fuel
    const drilling = !!pod.drilling;
    d.fuel -= (s.fuelDrain + (drilling ? s.drillFuel : 0)) * dt;
    if (!d.flags.lowFuel && d.fuel <= d.fuelMax * 0.2) { d.flags.lowFuel = true; this.emit('low-fuel'); }
    if (d.fuel <= 0) { d.fuel = 0; this.endDive('fuel'); return; }

    this.stepPod(dt);
    if (d.over) return;
    this.stepHeat(dt);
    if (d.over) return;
    this.stepCritters(dt);
    if (d.over) return;
    // smooth position
    if (pod.move) {
      const m = pod.move, k = Math.min(1, m.t / m.total);
      pod.fx = m.fx + (pod.x - m.fx) * k;
      pod.fy = m.fy + (pod.y - m.fy) * k;
    } else { pod.fx = pod.x; pod.fy = pod.y; }
  }

  stepPod(dt) {
    const d = this.dive, s = d.stats, pod = d.pod;
    if (pod.move) {
      pod.move.t += dt;
      if (pod.move.t < pod.move.total) return;
      pod.move = null;
    }
    const empty = (x, y) => this.inb(x, y) && d.grid[this.idx(x, y)] === EMPTY && !this.critterAt(x, y);
    const inp = this.input;
    const below = empty(pod.x, pod.y + 1);
    const airMove = (inp === 'up' && empty(pod.x, pod.y - 1)) || ((inp === 'left' || inp === 'right') && empty(pod.x + DIRS[inp][0], pod.y));
    if (below && !airMove) {
      if (!pod.falling) { pod.falling = true; this.emit('fall', { x: pod.x, y: pod.y }); }
      pod.drilling = null;
      this.moveTo(pod.x, pod.y + 1, 'down', s.moveTime / 2, false);
      return;
    }
    if (pod.falling && !below) { pod.falling = false; this.emit('land', { x: pod.x, y: pod.y }); }
    if (!inp) { pod.drilling = null; d._blocked = -1; return; }
    const [dx, dy] = DIRS[inp];
    const tx = pod.x + dx, ty = pod.y + dy;
    pod.dir = inp;
    if (pod.drilling && (pod.drilling.x !== tx || pod.drilling.y !== ty)) pod.drilling = null;
    if (!this.inb(tx, ty)) return this.block(tx, ty, null);
    const ti = this.idx(tx, ty);
    const crit = this.critterAt(tx, ty);
    if (crit) { this.attackCritter(crit, dt); return; }
    const tid = TILE_IDS[d.grid[ti]];
    const tile = TILES[tid];
    if (tile.kind === 'empty') { pod.drilling = null; this.moveTo(tx, ty, inp, s.moveTime, true); return; }
    if (inp === 'up') return this.block(tx, ty, tid);
    if (tile.kind === 'lava' || tile.hard === Infinity) return this.block(tx, ty, tid);
    if (tile.kind === 'bedrock' && s.drillTier < (tile.tier ?? 2)) return this.block(tx, ty, tid);
    d._blocked = -1;
    if (tile.kind === 'core') { this.drillCore(tx, ty, dt); return; }
    if (!pod.drilling) {
      const total = Math.max(0.03, (tile.hard ?? 1) / s.drillPower);
      pod.drilling = { x: tx, y: ty, t: (1 - d.hp[ti]) * total, total, tile: tid };
      this.emit('drill-start', { x: tx, y: ty, tile: tid });
    }
    const dr = pod.drilling;
    dr.t += dt;
    d.hp[ti] = Math.max(0, 1 - dr.t / dr.total);
    this.emit('drill', { x: tx, y: ty, tile: tid, progress: Math.min(1, dr.t / dr.total) });
    if (dr.t >= dr.total) {
      pod.drilling = null;
      this.digCell(tx, ty, true);
      if (d.over) return;
      if (d.grid[ti] === EMPTY && !this.critterAt(tx, ty)) this.moveTo(tx, ty, inp, s.moveTime, true);
    }
  }

  block(x, y, tile) {
    const d = this.dive;
    const key = this.inb(x, y) ? this.idx(x, y) : -2 - x - y * 1000;
    if (d._blocked === key) return;
    d._blocked = key;
    d.pod.drilling = null;
    this.emit('blocked', { x, y, tile });
  }

  moveTo(x, y, dir, time, emitMove) {
    const d = this.dive, pod = d.pod;
    pod.move = { fx: pod.fx, fy: pod.fy, t: 0, total: time };
    pod.x = x; pod.y = y;
    if (dir !== 'down' || !pod.falling) pod.dir = dir;
    if (emitMove) this.emit('move', { x, y, dir });
    this.reveal();
    d.depth = Math.max(0, (y - WORLD.surfaceRows) * mpr());
    if (d.depth > d.maxDepth) {
      d.maxDepth = d.depth;
      if (!d.flags.record && d.prevBest > 0 && d.maxDepth > d.prevBest) { d.flags.record = true; this.emit('depth-record', { depth: d.maxDepth }); }
    }
  }

  // Removes a cell's tile and applies what it held. byPod: the pod drilled it (vs a bomb or blast).
  digCell(x, y, byPod) {
    const d = this.dive, s = d.stats, i = this.idx(x, y);
    const tid = TILE_IDS[d.grid[i]];
    const tile = TILES[tid];
    if (!tile || tile.kind === 'empty') return;
    d.grid[i] = EMPTY;
    d.hp[i] = 1;
    d.cells += 1;
    this.emit('dug', { x, y, tile: tid });
    switch (tile.kind) {
      case 'ore': {
        const value = Math.round((tile.value ?? 1) * s.oreMult);
        if (d.cargoCount >= d.cargoMax) { this.emit('cargo-full', { ore: tid }); break; }
        d.cargo[tid] = (d.cargo[tid] || 0) + 1;
        d.cargoCount += 1;
        this.emit('ore', { x, y, ore: tid, value });
        break;
      }
      case 'fuel': {
        const amount = Math.round((tile.fuel ?? 20) * s.fuelCellBonus);
        d.fuel = Math.min(d.fuelMax, d.fuel + amount);
        d.found.fuelCells += 1;
        this.emit('fuel-cell', { x, y, amount });
        break;
      }
      case 'crate': {
        const [lo, hi] = tile.credits || [10, 30];
        const credits = Math.round(d.rng.int(lo, hi) * s.crateBonus);
        d.found.crates += credits;
        this.emit('crate', { x, y, credits });
        break;
      }
      case 'fossil': {
        const id = d.items[i];
        const f = FOSSILS.find((q) => q.id === id);
        const credits = f?.credits ?? 0;
        if (id && !d.found.fossils.includes(id)) { d.found.fossils.push(id); d.found.fossilCredits += credits; }
        this.emit('fossil', { x, y, id, credits });
        break;
      }
      case 'artifact': {
        const id = d.items[i];
        if (id && !d.found.artifacts.includes(id)) d.found.artifacts.push(id);
        this.emit('artifact', { x, y, id });
        break;
      }
      case 'gas': this.explodeGas(x, y, byPod ? 1 : 0.5); break;
      default:
        if (tile.dmg && byPod) this.hurt(tile.dmg, tid); // generic hazard tiles (acid ...)
    }
  }

  explodeGas(x, y, scale = 1) {
    const d = this.dive, s = d.stats, pod = d.pod;
    const tile = TILES[TILE_IDS[d.grid[this.idx(x, y)]]] || TILES[firstOfKind('gas')] || {};
    const near = Math.abs(pod.x - x) <= 1 && Math.abs(pod.y - y) <= 1;
    const dmg = near ? Math.round((tile.dmg ?? 20) * scale * (1 - s.gasFilter)) : 0;
    this.emit('gas', { x, y, dmg });
    const chain = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if ((!dx && !dy) || !this.inb(nx, ny) || (nx === pod.x && ny === pod.y)) continue;
      const k = kindOf(d.grid[this.idx(nx, ny)]);
      if (k === 'gas') chain.push([nx, ny]);
      else if (k === 'dirt' && d.rng.next() < 0.55) this.digCell(nx, ny, false);
    }
    if (dmg > 0) this.hurt(dmg, 'gas');
    for (const [cx, cy] of chain) if (!d.over && kindOf(d.grid[this.idx(cx, cy)]) === 'gas') { d.grid[this.idx(cx, cy)] = EMPTY; this.emit('dug', { x: cx, y: cy, tile: TILE_IDS[firstOfKind('gas') ? TIDX[firstOfKind('gas')] : 0] }); this.explodeGas(cx, cy, 0.5); }
  }

  hurt(dmg, source, extra = {}) {
    const d = this.dive;
    if (d.over || dmg <= 0) return;
    d.hull = Math.max(0, d.hull - dmg);
    this.emit('hurt', { dmg, source, ...extra });
    if (!d.flags.lowHull && d.hull <= d.hullMax * 0.25 && d.hull > 0) { d.flags.lowHull = true; this.emit('low-hull'); }
    if (d.hull <= 0) this.endDive('wreck');
  }

  stepHeat(dt) {
    const d = this.dive, s = d.stats, { x, y } = d.pod;
    let heat = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      if (!this.inb(x + dx, y + dy)) continue;
      const t = tileOf(d.grid[this.idx(x + dx, y + dy)]);
      if (t.heat) heat = Math.max(heat, (dx && dy) ? t.heat * 0.5 : t.heat);
    }
    if (heat <= 0) { d._heatT = 0; return; }
    const dmg = heat * (1 - s.heatShield) * dt;
    d.hull = Math.max(0, d.hull - dmg);
    d._heatAcc += dmg;
    d._heatT += dt;
    if (d._heatT >= 0.25 || d.hull <= 0) {
      this.emit('heat', { dmg: Math.round(d._heatAcc * 10) / 10 });
      d._heatAcc = 0; d._heatT = 0;
    }
    if (!d.flags.lowHull && d.hull <= d.hullMax * 0.25 && d.hull > 0) { d.flags.lowHull = true; this.emit('low-hull'); }
    if (d.hull <= 0) this.endDive('wreck');
  }

  drillCore(x, y, dt) {
    const d = this.dive, s = d.stats, m = this.meta, p = d.planet;
    const pod = d.pod;
    if (!pod.drilling || !pod.drilling.core) {
      pod.drilling = { x, y, t: 0, total: Infinity, tile: TILE_IDS[d.grid[this.idx(x, y)]], core: true };
      this.emit('drill-start', { x, y, tile: pod.drilling.tile });
    }
    const dmg = Math.min(m.coreHp[p], s.drillPower * dt * s.coreDmg);
    this.damageCore(dmg);
    if (!d.over) this.emit('drill', { x, y, tile: pod.drilling.tile, progress: 1 - m.coreHp[p] / d.coreMax });
  }

  damageCore(dmg) {
    const d = this.dive, m = this.meta, p = d.planet;
    if (m.coreHp[p] <= 0 || dmg <= 0) return;
    dmg = Math.min(dmg, m.coreHp[p]);
    m.coreHp[p] -= dmg;
    d.coreHit += dmg;
    d._coreAcc += dmg;
    d._coreT += this._dt || WORLD.step;
    const frac = Math.max(0, m.coreHp[p] / d.coreMax);
    for (const i of d.coreCells) d.hp[i] = frac;
    if (d._coreT >= 0.1 || m.coreHp[p] <= 1e-6 || dmg > 5) {
      this.emit('core-hit', { dmg: Math.round(d._coreAcc * 10) / 10, hp: Math.max(0, m.coreHp[p]), max: d.coreMax });
      d._coreAcc = 0; d._coreT = 0;
    }
    if (m.coreHp[p] <= 1e-6) {
      m.coreHp[p] = 0;
      for (const i of d.coreCells) { d.grid[i] = EMPTY; d.hp[i] = 1; }
      m.cracked[p] = true;
      d.pod.drilling = null;
      this.emit('core-crack', { planet: p });
      this.endDive('core');
    }
  }

  attackCritter(c, dt) {
    const d = this.dive, s = d.stats, pod = d.pod;
    if (!pod.drilling || pod.drilling.critter !== c.id) {
      pod.drilling = { x: c.x, y: c.y, t: 0, total: c.maxHp / s.drillPower, tile: 'critter', critter: c.id };
      this.emit('drill-start', { x: c.x, y: c.y, tile: 'critter' });
    }
    const dmg = s.drillPower * dt;
    c.hp -= dmg;
    pod.drilling.t += dt;
    this.emit('critter-hit', { id: c.id, x: c.x, y: c.y, dmg });
    if (c.hp <= 0) this.killCritter(c);
  }

  killCritter(c) {
    const d = this.dive, s = d.stats;
    const def = CRITTERS[c.type] || {};
    const bounty = Math.round((def.bounty ?? 10) * s.bounty);
    d.bounty += bounty;
    d.critters = d.critters.filter((q) => q !== c);
    if (d.pod.drilling?.critter === c.id) d.pod.drilling = null;
    this.meta.stats.crittersKilled += 1;
    this.emit('critter-kill', { id: c.id, critter: c.type, x: c.x, y: c.y, bounty });
  }

  stepCritters(dt) {
    const d = this.dive, s = d.stats, pod = d.pod;
    for (const c of d.critters) {
      const def = CRITTERS[c.type] || {};
      const through = def.through || ['dirt', 'empty'];
      c.hitCd = Math.max(0, c.hitCd - dt);
      const dist = Math.abs(c.x - pod.x) + Math.abs(c.y - pod.y);
      const sensing = dist <= (def.sense ?? 6);
      c.acc += dt * (def.speed ?? 1) * (sensing ? 1 : 0.3);
      if (c.acc >= 1 && dist > 1) {
        c.acc = 0;
        let opts;
        if (sensing) {
          const sx = Math.sign(pod.x - c.x), sy = Math.sign(pod.y - c.y);
          const ax = [sx, 0], ay = [0, sy];
          opts = Math.abs(pod.x - c.x) >= Math.abs(pod.y - c.y) ? [ax, ay] : [ay, ax];
          opts = opts.filter(([a, b]) => a || b);
        } else {
          opts = [d.rng.pick([[1, 0], [-1, 0], [0, 1], [0, -1]])];
        }
        for (const [mx, my] of opts) {
          const nx = c.x + mx, ny = c.y + my;
          if (!this.inb(nx, ny) || ny < WORLD.surfaceRows + 2) continue;
          if (nx === pod.x && ny === pod.y) continue;
          if (d.critters.some((o) => o !== c && o.x === nx && o.y === ny)) continue;
          const ni = this.idx(nx, ny);
          const k = kindOf(d.grid[ni]);
          if (!through.includes(k)) continue;
          if (k !== 'empty') { d.grid[ni] = EMPTY; d.hp[ni] = 1; }
          c.x = nx; c.y = ny;
          c.dir = mx < 0 ? 'left' : mx > 0 ? 'right' : my < 0 ? 'up' : 'down';
          this.emit('critter-move', { id: c.id, x: nx, y: ny });
          break;
        }
      }
      c.fx += (c.x - c.fx) * Math.min(1, dt * 10);
      c.fy += (c.y - c.fy) * Math.min(1, dt * 10);
      // contact
      const touch = Math.abs(c.x - pod.x) + Math.abs(c.y - pod.y) <= 1;
      if (touch && c.hitCd <= 0) {
        c.hitCd = def.hitCooldown ?? 1;
        const dmg = Math.round((def.dmg ?? 8) * (1 - s.armor) * 10) / 10;
        this.hurt(dmg, 'critter', { id: c.id, critter: c.type });
        if (d.over) return;
      }
    }
  }

  bomb() {
    if (this.phase !== 'dive' || !this.dive || this.dive.over) return false;
    const d = this.dive, s = d.stats, pod = d.pod;
    if (d.bombs <= 0) return false;
    d.bombs -= 1;
    d.bombsUsed += 1;
    this.emit('bomb', { x: pod.x, y: pod.y });
    const r = Math.max(1, s.bombRadius ?? 1);
    let coreTouched = false;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = pod.x + dx, y = pod.y + dy;
      if (!this.inb(x, y) || (!dx && !dy)) continue;
      const i = this.idx(x, y);
      const tile = tileOf(d.grid[i]);
      const c = this.critterAt(x, y);
      if (c) this.killCritter(c);
      if (tile.kind === 'empty' || tile.kind === 'lava' || tile.hard === Infinity) continue;
      if (tile.kind === 'core') { coreTouched = true; continue; }
      if (tile.kind === 'bedrock' && s.drillTier < (tile.tier ?? 2) - (s.bombTier ?? 0)) continue;
      if (tile.kind === 'gas') { d.grid[i] = EMPTY; this.emit('dug', { x, y, tile: TILE_IDS[TIDX[firstOfKind('gas')]] }); continue; } // bombs vent gas safely
      this.digCell(x, y, false);
      if (d.over) return true;
    }
    if (coreTouched) {
      const chunk = Math.max(20, 0.05 * d.coreMax) * s.coreDmg * (s.bombCore ?? 1);
      d._coreT = 1; // force a core-hit event
      this.damageCore(chunk);
    }
    pod.drilling = null;
    return true;
  }

  // ------------------------------------------------------------ dive end
  endDive(reason) {
    const d = this.dive, m = this.meta, s = d.stats, p = d.planet;
    if (!d || d.over) return;
    d.over = true;
    d.reason = reason;
    d.pod.drilling = null;
    if (reason === 'wreck') {
      const keep = s.wreckKeep ?? 0.5;
      for (const id of Object.keys(d.cargo)) {
        const lose = Math.ceil(d.cargo[id] * (1 - keep));
        if (lose > 0) { d.lost[id] = lose; d.cargo[id] -= lose; d.cargoCount -= lose; }
        if (d.cargo[id] <= 0) delete d.cargo[id];
      }
      m.stats.wrecks += 1;
    }
    const ore = {};
    let oreCredits = 0;
    for (const [id, count] of Object.entries(d.cargo)) {
      const value = Math.round(count * (TILES[id].value ?? 1) * s.oreMult);
      ore[id] = { count, value };
      oreCredits += value;
    }
    const total = oreCredits + d.found.crates + d.found.fossilCredits + d.bounty;
    const record = d.maxDepth > d.prevBest;
    m.credits += total;
    m.bestDepth[p] = Math.max(m.bestDepth[p] || 0, d.maxDepth);
    for (const id of d.found.artifacts) if (!m.artifacts.includes(id)) m.artifacts.push(id);
    for (const id of d.found.fossils) if (!m.fossils.includes(id)) m.fossils.push(id);
    m.stats.oreMined += d.cargoCount;
    m.stats.creditsEarned += total;
    m.stats.cellsDrilled += d.cells;
    m.stats.bombsUsed += d.bombsUsed;
    let shards = 0;
    if (reason === 'core') {
      shards = (PLANETS[p].core.shards ?? 1) + (m.endless || 0);
      m.shards += shards;
    }
    this.lastHaul = {
      reason, planet: p, ore, oreCredits,
      crateCredits: d.found.crates, fossilCredits: d.found.fossilCredits, bounty: d.bounty, total,
      lost: d.lost, depth: d.maxDepth, record,
      artifacts: [...d.found.artifacts], fossils: [...d.found.fossils],
      coreDamage: Math.round(d.coreHit), cracked: reason === 'core', shards,
      coreHp: m.coreHp[p], coreMax: d.coreMax,
      time: Math.round(d.time * 10) / 10, fuelCells: d.found.fuelCells,
    };
    this.lastDive = d;
    this.dive = null;
    this.phase = 'base';
    this.input = null;
    this.emit('dive-end', { reason, haul: this.lastHaul });
  }

  // ------------------------------------------------------------ planets
  canLaunch() { return this.phase === 'base' && !!this.meta.cracked[this.meta.planet]; }
  launch() {
    if (!this.canLaunch()) return false;
    const m = this.meta, n = PLANETS.length;
    if (!m.won && m.planet < n - 1) {
      m.planet += 1;
      m.dives = 0;
      this.emit('launch', { planet: m.planet });
      return true;
    }
    if (!m.won) {
      m.won = true;
      m.wonAtDives = m.totalDives;
      this.emit('win', { dives: m.totalDives });
    }
    // endless: loop the planets with harder cores
    m.endless = (m.endless || 0) + 1;
    m.planet = (m.planet + 1) % n;
    const max = Math.round(PLANETS[m.planet].core.hp * Math.pow(ENDLESS_GROWTH, m.endless));
    m.coreMax[m.planet] = max;
    m.coreHp[m.planet] = max;
    m.cracked[m.planet] = false;
    m.dives = 0;
    this.emit('launch', { planet: m.planet, endless: m.endless });
    return true;
  }
}
