// The rules of Core Sample. Pure logic: no DOM, runs in Node for the playtest.
// Contract: docs/ARCHITECTURE.md. Content and tuning live in data.js; nothing here hardcodes
// content ids except generic tile kinds (empty, dirt, rock, bedrock, gas, lava, ice, fuel,
// crate, ore, artifact, fossil, core) and the default tile ids 'rock' and 'bedrock'.
import {
  WORLD, CORE_BEAT, TILES, TILE_IDS, PLANETS, UPGRADES, PERKS, ARTIFACTS, FOSSILS, CRITTERS, ENDLESS,
  levelCost, perkCost as perkCostOf, computeStats, STAT_INFO, FRACTION_STATS,
} from './data.js';
import { makeRng } from './rng.js';

const TIDX = Object.fromEntries(TILE_IDS.map((id, i) => [id, i]));
const EMPTY = 0; // TILE_IDS[0] is 'empty'
const KIND = TILE_IDS.map((id) => TILES[id].kind || 'empty'); // tile index -> kind
const DIRS = { left: [-1, 0], right: [1, 0], down: [0, 1], up: [0, -1] };
const STEP4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const INT_STATS = ['cargoMax', 'bombs', 'drones', 'drillTier', 'radar', 'bombRadius', 'oreSense', 'artifactSense'];
const LOW_FUEL = 0.2, LOW_HULL = 0.25; // warn below these fractions (re-armed above 0.35 / 0.4)

const S_ROWS = () => WORLD.surfaceRows;
const mpr = () => WORLD.metresPerRow ?? 2;
const chamberRowsOf = (planet) => Math.max(WORLD.coreRows ?? 6, (planet.core?.h ?? 3) + 2);
const tileOf = (tileIdx) => TILES[TILE_IDS[tileIdx]] ?? TILES.empty;
const firstOfKind = (kind) => TILE_IDS.find((id) => TILES[id].kind === kind);
const idxOf = (id, kindFallback) => {
  if (id && id in TIDX) return TIDX[id];
  const f = kindFallback && firstOfKind(kindFallback);
  return f ? TIDX[f] : -1;
};
// Dug map: one bit per ground cell (index (y - surfaceRows) * cols + x) that the pod ever dug or
// passed through on a planet, kept in meta.dug[planet] as base64. Planet 4 is about 650 bytes.
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function encodeDug(bytes) {
  let n = bytes.length;
  while (n > 0 && !bytes[n - 1]) n--; // trailing zero bytes are implied
  let out = '';
  for (let i = 0; i < n; i += 3) {
    const a = bytes[i], b = i + 1 < n ? bytes[i + 1] : 0, c = i + 2 < n ? bytes[i + 2] : 0;
    const v = (a << 16) | (b << 8) | c;
    out += B64[(v >> 18) & 63] + B64[(v >> 12) & 63] + (i + 1 < n ? B64[(v >> 6) & 63] : '=') + (i + 2 < n ? B64[v & 63] : '=');
  }
  return out;
}
export function decodeDug(str, minBytes = 0) {
  const s = typeof str === 'string' ? str.replace(/[^A-Za-z0-9+/]/g, '') : '';
  const n = Math.floor((s.length * 6) / 8);
  const out = new Uint8Array(Math.max(n, minBytes));
  let bits = 0, acc = 0, o = 0;
  for (let i = 0; i < s.length && o < n; i++) {
    acc = (acc << 6) | B64.indexOf(s[i]); bits += 6;
    if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 255; }
  }
  return out;
}
export const dugBit = (bytes, i) => i >= 0 && (i >> 3) < bytes.length && !!(bytes[i >> 3] & (1 << (i & 7)));

// [id, n] lists may also hold plain ids (n = 1) or {id, p}.
const pairs = (list) => (list || []).map((e) => (Array.isArray(e) ? e : typeof e === 'string' ? [e, 1] : [e.id, e.p ?? e.n ?? 1]));

export function hashSeed(a, b) {
  let h = (Math.imul(a >>> 0, 0x9e3779b1) ^ Math.imul((b + 0x7f4a7c15) >>> 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  return h || 1;
}

// Depth in metres of grid row y (0 above ground).
export const depthOfRow = (y) => Math.max(0, (y - S_ROWS()) * mpr());
// Depth of the planet's core in metres: the most a dive can read or record.
export const coreDepth = (p) => (PLANETS[p]?.depth ?? 0) * mpr();

// True if the pod with these stats can drill this tile at all (ignores the floor row).
export function canDrillTile(tile, stats) {
  if (!tile || tile.kind === 'empty' || tile.kind === 'lava' || !Number.isFinite(tile.hard)) return false;
  if (tile.kind === 'bedrock' && (stats.drillTier ?? 1) < (tile.tier ?? 2)) return false;
  return true;
}

// Name of the upgrade that brings the drill to `tier` (the n-th drillTier upgrade), e.g. 'Diamond Bit'.
export function tierUpgradeName(tier) {
  const base = 1; // BASE_STATS.drillTier
  const ups = UPGRADES.filter((u) => u.stat === 'drillTier');
  return (ups[Math.max(0, tier - base - 1)] || ups[ups.length - 1])?.name ?? null;
}

// Prints a stat value the way STAT_INFO says (used by upgradePreview).
export function fmtStat(info, v) {
  if (v == null || Number.isNaN(v)) return '-';
  const u = info.unit || '';
  switch (info.fmt) {
    case 'x': return `x${v.toFixed(2)}`;
    case 'pct': return `${Math.round(v * 100)}%`;
    case 'n1': return `${v.toFixed(1)}${u}`;
    case 'n2': return `${v.toFixed(2)}${u}`;
    case 'blast': { const n = Math.round(v) * 2 + 1; return `${n}x${n}`; }
    case 'speed': return `${(1 / v).toFixed(1)} cells/s`;
    default: return `${Math.round(v * 100) / 100}${u}`;
  }
}

// ---------------------------------------------------------------- world generation

// Builds the grid for a dive. Deterministic for (planetIndex, seed, opts).
// opts: { coreHp, coreMax, skipArtifacts: [ids], skipFossils: [ids], diveSeed, dug: Uint8Array }
// The planet is persistent: `seed` is the planet's world seed (meta.worldSeed) and fixes the terrain
// (dirt bands, hard rock, bedrock, ice, lava/acid lakes, the shelf). `dug` (the planet's dug map) is
// carved out of that terrain, so old shafts are open. Then `diveSeed` rolls what regrows each dive, only
// in undug ground: ores, gas/spore pockets, fuel cells, crates, fossils, artifacts and critters.
export function buildWorld(planetIndex, seed, opts = {}) {
  const planet = PLANETS[planetIndex];
  let rng = makeRng(hashSeed(seed, planetIndex + 1)); // terrain; switched to the dive rng after carving
  const cols = WORLD.cols;
  const S = S_ROWS();
  const depth = planet.depth;
  const chamberRows = chamberRowsOf(planet);
  const rows = S + depth + chamberRows;
  const N = cols * rows;
  const grid = new Uint16Array(N);
  const hp = new Float32Array(N).fill(1);
  const seen = new Uint8Array(N);
  const items = {}; // cell index -> artifact/fossil id
  const at = (x, y) => y * cols + x;
  const inb = (x, y) => x >= 0 && x < cols && y >= 0 && y < rows;
  const bandAt = (g) => planet.bands.find((b) => g >= b.from && g < b.to) || planet.bands[planet.bands.length - 1];
  const gasI = idxOf('gas', 'gas');
  const lavaI = idxOf('lava', 'lava');
  const fuelI = idxOf('fuel', 'fuel');
  const crateI = idxOf('crate', 'crate');
  const artI = idxOf('artifact', 'artifact');
  const fosI = idxOf('fossil', 'fossil');
  const coreI = idxOf('core', 'core');
  const floorI = idxOf('bedrock', 'bedrock');
  const startX = Math.floor(cols / 2);
  const dirtOf = (band) => idxOf(band.dirt, 'dirt');
  const kindAt = (x, y) => KIND[grid[at(x, y)]];

  // 1. dirt per band
  for (let g = 0; g < depth; g++) {
    const d = dirtOf(bandAt(g));
    for (let x = 0; x < cols; x++) grid[at(x, S + g)] = d;
  }
  const randCell = (gFrom, gTo) => [rng.int(0, cols - 1), S + rng.int(gFrom, Math.max(gFrom, gTo - 1))];
  const safeStart = (x, y) => y - S < 6 && Math.abs(x - startX) <= 3; // an easy shaft near the surface

  // 2. terrain per band (world seed): hard rock, bedrock, ice and the like, lava/acid lakes
  const TERRAIN_KINDS = new Set(['dirt', 'rock', 'bedrock', 'ice']);
  const bandCtx = (band) => {
    const from = band.from, to = Math.min(band.to, depth);
    const cells = (to - from) * cols;
    const dI = dirtOf(band);
    const inBand = (x, y) => inb(x, y) && y - S >= from && y - S < to;
    // Random-walk clumps; expected cells placed ~= prob * cells (clumps overlap a little).
    const scatter = (tileI, prob, clump = 1) => {
      if (tileI < 0 || !(prob > 0)) return;
      const avg = clump > 1 ? clump : 1;
      const seeds = Math.max(0, Math.round((prob * cells) / avg + rng.next() - 0.5));
      for (let n = 0; n < seeds; n++) {
        let [x, y] = randCell(from, to);
        const size = clump > 1 ? rng.int(1, clump * 2 - 1) : 1;
        for (let k = 0; k < size; k++) {
          if (inBand(x, y) && grid[at(x, y)] === dI && !safeStart(x, y)) grid[at(x, y)] = tileI;
          const [dx, dy] = rng.pick(STEP4);
          x += dx; y += dy;
        }
      }
    };
    const extras = [...pairs(band.tiles), ...pairs(band.extra)];
    return { from, to, cells, dI, inBand, scatter, extras };
  };
  for (const band of planet.bands) {
    const { from, to, cells, inBand, scatter, extras } = bandCtx(band);
    if (cells <= 0) continue;
    scatter(idxOf(band.rockTile || 'rock', 'rock'), band.rock, 3);
    scatter(idxOf(band.bedrockTile || 'bedrock', 'bedrock'), band.bedrock, 2);
    for (const [id, p] of extras) {
      const ti = idxOf(id);
      if (ti < 0 || !TERRAIN_KINDS.has(KIND[ti])) continue; // lava-kind extras (acid) are lakes below; pickups regrow per dive
      scatter(ti, p, KIND[ti] === 'ice' ? 3 : 1);
    }
    // lakes of lava-kind tiles (lava, acid): flat pools with a rock rim below
    const lakes = [];
    if (band.lava > 0 && lavaI >= 0) lakes.push([lavaI, band.lava]);
    for (const [id, p] of extras) { const ti = idxOf(id); if (ti >= 0 && KIND[ti] === 'lava' && p > 0) lakes.push([ti, p]); }
    const rimI = idxOf(band.rockTile || 'rock', 'rock');
    for (const [li, p] of lakes) {
      const count = Math.max(1, Math.round((p * cells) / 9 + rng.next() - 0.5));
      for (let n = 0; n < count; n++) {
        const w = rng.int(2, Math.min(8, cols - 6));
        const h = rng.int(1, 2);
        const cx = rng.int(0, cols - w);
        const cy = S + rng.int(from + 1, Math.max(from + 1, to - h - 1));
        for (let yy = cy; yy < cy + h; yy++) {
          const inset = yy === cy + h - 1 && h > 1 ? 1 : 0;
          for (let xx = cx + inset; xx < cx + w - inset; xx++) {
            if (!inBand(xx, yy) || safeStart(xx, yy)) continue;
            grid[at(xx, yy)] = li;
          }
        }
        if (rimI >= 0) for (let xx = cx; xx < cx + w; xx++) if (inBand(xx, cy + h) && kindAt(xx, cy + h) === 'dirt' && rng.next() < 0.6) grid[at(xx, cy + h)] = rimI;
      }
    }
  }

  // 3. bedrock shelf: full width, `gaps` open columns that line up through every shelf row
  const shelf = planet.shelf;
  if (shelf && shelf.rows > 0) {
    const shelfI = idxOf(shelf.tile, 'bedrock');
    const gaps = new Set(rng.pickDistinct([...Array(cols - 2).keys()].map((k) => k + 1), Math.max(1, shelf.gaps ?? 1)));
    for (let r = 0; r < shelf.rows; r++) {
      const g = shelf.at + r;
      if (g < 0 || g >= depth) continue;
      const dI = dirtOf(bandAt(g));
      for (let x = 0; x < cols; x++) grid[at(x, S + g)] = gaps.has(x) ? dI : shelfI;
    }
  }

  // 4. no row is ever (almost) all lava: keep at least 4 non-lava cells
  for (let g = 0; g < depth; g++) {
    const y = S + g;
    const lavaXs = [];
    for (let x = 0; x < cols; x++) if (KIND[grid[at(x, y)]] === 'lava') lavaXs.push(x);
    const dI = dirtOf(bandAt(g));
    rng.shuffle(lavaXs);
    while (cols - lavaXs.length < 4) grid[at(lavaXs.pop(), y)] = dI;
  }

  // 5. the starting shaft: plain dirt plus a few easy ores so the first seconds pay
  const firstBand = planet.bands[0];
  const firstOres = pairs(firstBand.ores).map(([id]) => idxOf(id)).filter((i) => i >= 0);
  for (let g = 0; g < 5; g++) {
    for (let x = startX - 2; x <= startX + 2; x++) {
      const kd = kindAt(x, S + g);
      if (kd !== 'dirt' && kd !== 'ore') grid[at(x, S + g)] = dirtOf(firstBand);
    }
  }

  // 5b. carve the dug map: every ground cell ever dug on this planet is open (no ore regrows there)
  const dug = opts.dug;
  if (dug && dug.length) {
    for (let g = 0; g < depth; g++) for (let x = 0; x < cols; x++) {
      const bit = g * cols + x;
      if ((bit >> 3) < dug.length && (dug[bit >> 3] & (1 << (bit & 7)))) grid[at(x, S + g)] = EMPTY;
    }
  }

  // 5c. what regrows each dive, only in undug ground (dive seed): gas, fuel, crates, pickup tiles, ore veins
  rng = makeRng(hashSeed(opts.diveSeed ?? seed, planetIndex + 101));
  for (const band of planet.bands) {
    const { cells, inBand, scatter, extras, from, to } = bandCtx(band);
    if (cells <= 0) continue;
    scatter(gasI, band.gas, 1);
    scatter(fuelI, band.fuel, 1);
    scatter(crateI, band.crate, 1);
    for (const [id, p] of extras) {
      const ti = idxOf(id);
      if (ti < 0 || TERRAIN_KINDS.has(KIND[ti]) || KIND[ti] === 'lava') continue;
      scatter(ti, p, 1);
    }
    // ore veins: random-walk clusters of 1..5 (avg 3) that replace dirt or rock
    for (const [id, p] of pairs(band.ores)) {
      const oI = idxOf(id);
      if (oI < 0 || !(p > 0)) continue;
      const veins = Math.max(0, Math.round((p * cells) / 3 + rng.next() - 0.5));
      for (let v = 0; v < veins; v++) {
        let [x, y] = randCell(from, to);
        const size = rng.int(1, 5);
        for (let k = 0; k < size; k++) {
          if (inBand(x, y)) {
            const kd = kindAt(x, y);
            if (kd === 'dirt' || kd === 'rock') grid[at(x, y)] = oI;
          }
          const [dx, dy] = rng.pick([[1, 0], [-1, 0], [0, 1], [0, -1], [1, 0], [-1, 0]]);
          x += dx; y += dy;
        }
      }
    }
  }
  // the starting shaft gets a few easy ores so the first seconds pay (in undug cells only)
  if (firstOres.length) for (let n = 0; n < 3; n++) {
    const x = startX + rng.int(-2, 2), y = S + rng.int(1, 4);
    if (kindAt(x, y) === 'dirt') grid[at(x, y)] = firstOres[0];
  }

  // 6. artifacts (one per unfound id, in its band) and fossils (unfound ones, ~60% per dive)
  const placeSpecial = (tileI, id, gFrom, gTo) => {
    const lo = Math.max(6, gFrom), hi = Math.max(lo + 1, Math.min(depth, gTo));
    for (let tries = 0; tries < 60; tries++) {
      const [x, y] = randCell(lo, hi);
      const kd = kindAt(x, y);
      if (kd === 'dirt' || kd === 'rock') { grid[at(x, y)] = tileI; items[at(x, y)] = id; return true; }
    }
    return false;
  };
  const skipA = new Set(opts.skipArtifacts || []);
  const skipF = new Set(opts.skipFossils || []);
  if (artI >= 0) {
    const ids = planet.artifacts || ARTIFACTS.filter((a) => a.planet === planetIndex).map((a) => a.id);
    ids.forEach((id, k) => {
      if (skipA.has(id)) return;
      const def = ARTIFACTS.find((a) => a.id === id);
      const band = planet.bands[def?.band ?? Math.min(planet.bands.length - 1, k)] || planet.bands[0];
      placeSpecial(artI, id, band.from, band.to);
    });
  }
  if (fosI >= 0) {
    for (const band of planet.bands) {
      for (const id of band.fossils || []) {
        if (skipF.has(id)) continue;
        if (rng.next() < (band.fossilChance ?? 0.6)) placeSpecial(fosI, id, band.from, band.to);
      }
    }
  }

  // 7. core chamber: an open cavern, the core block centered, a solid floor
  const chamberTop = S + depth;
  for (let y = chamberTop; y < rows; y++) for (let x = 0; x < cols; x++) grid[at(x, y)] = EMPTY;
  const core = planet.core || { w: 6, h: 3 };
  const coreCells = [];
  const coreX = Math.floor((cols - core.w) / 2);
  const coreY = rows - 1 - core.h; // sits on the floor
  const coreMax = opts.coreMax ?? core.hp;
  const coreHp = opts.coreHp ?? coreMax;
  if (coreHp > 0 && coreI >= 0) {
    for (let y = coreY; y < coreY + core.h; y++) {
      for (let x = coreX; x < coreX + core.w; x++) {
        grid[at(x, y)] = coreI;
        hp[at(x, y)] = Math.max(0, Math.min(1, coreHp / coreMax));
        coreCells.push(at(x, y));
      }
    }
  }
  if (floorI >= 0) for (let x = 0; x < cols; x++) grid[at(x, rows - 1)] = floorI; // undrillable floor
  // The core is the bottom of the world: beside and below it is solid floor, so the pod can only
  // reach the core from the chamber above it and never get past it.
  if (floorI >= 0) for (let y = coreY; y < rows; y++) for (let x = 0; x < cols; x++) if (grid[at(x, y)] !== coreI || !(coreHp > 0)) grid[at(x, y)] = floorI;

  // 8. reachability: sweep rows down, moving down/left/right through cells the expected drill can pass
  // (never lava; bedrock only up to the expected tier: gateTier - 1 above the shelf, the arrival tier,
  // and gateTier from the shelf down). A row with no reachable cell gets one carved below a reachable cell.
  const gateTier = planet.gateTier ?? 1;
  const shelfAt = shelf && shelf.rows > 0 ? shelf.at : 0;
  const tierAt = (y) => (y - S >= shelfAt ? gateTier : Math.max(1, gateTier - 1));
  const passable = (i, y) => {
    const t = tileOf(grid[i]);
    if (t.kind === 'lava' || t.kind === 'core') return false;
    return t.kind !== 'bedrock' || (t.tier ?? 2) <= tierAt(y);
  };
  let reach = new Uint8Array(cols);
  reach[startX] = 1;
  for (let y = S; y <= chamberTop; y++) {
    const row = new Uint8Array(cols);
    for (let x = 0; x < cols; x++) if (reach[x] && passable(at(x, y), y)) row[x] = 1;
    if (!row.some(Boolean)) {
      const cands = [];
      for (let x = 0; x < cols; x++) if (reach[x]) cands.push(x);
      const x = cands.length ? rng.pick(cands) : startX;
      grid[at(x, y)] = y < chamberTop ? dirtOf(bandAt(y - S)) : EMPTY;
      delete items[at(x, y)];
      row[x] = 1;
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (let x = 1; x < cols; x++) if (row[x - 1] && !row[x] && passable(at(x, y), y)) { row[x] = 1; changed = true; }
      for (let x = cols - 2; x >= 0; x--) if (row[x + 1] && !row[x] && passable(at(x, y), y)) { row[x] = 1; changed = true; }
    }
    reach = row;
  }

  // 9. critters: band.critters = [[critterId, count]], spawned in dirt away from the start
  const critters = [];
  let cid = 1;
  const danger = planet.danger ?? 1;
  for (const band of planet.bands) {
    const from = Math.max(band.from, 8), to = Math.min(band.to, depth);
    if (to <= from) continue;
    // with band.critterCount: that many, types picked by weight; without: each pair is [type, count]
    const types = pairs(band.critters).filter(([t, w]) => CRITTERS[t] && w > 0);
    if (!types.length) continue;
    const spawns = [];
    if (band.critterCount != null) {
      const totalW = types.reduce((a, [, w]) => a + w, 0);
      for (let n = 0; n < band.critterCount; n++) {
        let r = rng.next() * totalW, pick = types[types.length - 1][0];
        for (const [t, w] of types) { r -= w; if (r < 0) { pick = t; break; } }
        spawns.push(pick);
      }
    } else for (const [t, c] of types) for (let n = 0; n < c; n++) spawns.push(t);
    for (const type of spawns) {
      const def = CRITTERS[type];
      for (let tries = 0; tries < 30; tries++) {
        const [x, y] = randCell(from, to);
        const i = at(x, y);
        if (KIND[grid[i]] !== 'dirt') continue;
        if (critters.some((c) => Math.abs(c.x - x) + Math.abs(c.y - y) < 3)) continue;
        grid[i] = EMPTY;
        const maxHp = (def.hp ?? 1) * danger;
        critters.push({ id: cid++, type, x, y, fx: x, fy: y, hp: maxHp, maxHp, dir: rng.next() < 0.5 ? 'left' : 'right', acc: rng.next(), hitCd: 0 });
        break;
      }
    }
  }

  return {
    planet: planetIndex, seed, cols, rows, grid, hp, seen, items, critters, coreCells, startX, chamberTop, coreTop: coreY, floorI,
    coreRect: { x: coreX, y: coreY, w: core.w, h: core.h },
  };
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
  dug: PLANETS.map(() => ''),   // per planet: base64 bitset of ground cells ever dug (see encodeDug)
  worldSeed: PLANETS.map(() => 0), // per planet: the persistent world's terrain seed (0 = made at the first dive there)
});

// Fills missing fields and grows per-planet arrays (old saves, content changes).
function fitMeta(m) {
  const base = newMeta();
  const out = { ...base, ...m, stats: { ...base.stats, ...(m.stats || {}) } };
  for (const k of ['coreHp', 'coreMax', 'cracked', 'bestDepth']) {
    const arr = Array.isArray(m[k]) ? m[k].slice(0, PLANETS.length) : [];
    while (arr.length < PLANETS.length) arr.push(base[k][arr.length]);
    out[k] = arr;
  }
  out.coreMax = out.coreMax.map((v, i) => (v != null && Number.isFinite(+v) && +v > 0 ? +v : base.coreMax[i]));
  out.coreHp = out.coreHp.map((v, i) => (v != null && v !== "" && Number.isFinite(+v) ? Math.min(Math.max(0, +v), out.coreMax[i]) : out.coreMax[i]));
  out.upgrades = { ...(m.upgrades || {}) };
  out.perks = { ...(m.perks || {}) };
  out.artifacts = [...(m.artifacts || [])];
  out.fossils = [...(m.fossils || [])];
  out.planet = Math.min(Math.max(0, out.planet | 0), PLANETS.length - 1);
  out.bestDepth = out.bestDepth.map((v, i) => Math.min(Number.isFinite(+v) ? Math.max(0, +v) : 0, coreDepth(i)));
  for (const k of ['credits', 'shards']) out[k] = Number.isFinite(+out[k]) ? Math.max(0, +out[k]) : 0;
  out.dug = PLANETS.map((_, i) => (Array.isArray(m.dug) && typeof m.dug[i] === 'string' ? m.dug[i] : ''));
  out.worldSeed = PLANETS.map((_, i) => (Array.isArray(m.worldSeed) && Number.isFinite(+m.worldSeed[i]) ? (+m.worldSeed[i] >>> 0) : 0));
  return out;
}

export class Game {
  constructor({ seed, save } = {}) {
    this.seed = ((save?.seed ?? seed ?? Math.floor(Math.random() * 2 ** 31)) >>> 0) || 1;
    this.meta = fitMeta(save?.meta || {});
    this.phase = 'base';
    this.dive = null;
    this.lastDive = null; // the dive that just ended (the scene may keep drawing it)
    this.lastHaul = null;
    this.events = [];
    this.input = null;
    this._mark = 0;                    // events before this index were already delivered by step()
    this._droneAcc = save?.droneAcc || 0; // fractional drone credits not yet paid
    this._droneTimer = 0;
    this.recovered = null; // the haul of a dive that was cut off by a reload (banked from save.dive)
    this.refunded = this.refundDeadLevels(); // credits paid back for levels that did nothing (old saves)
    if (save?.dive) this.bankDive(save.dive);
  }

  // A level whose stat is already at its cap (e.g. Heat Shield at 90% with the Ember Crown) does nothing.
  // Such levels cannot be bought; levels bought before this rule are refunded once, on load.
  refundDeadLevels() {
    let paid = 0;
    for (const u of UPGRADES) {
      if (!FRACTION_STATS.includes(u.stat)) continue; // only capped stats (heat shield, gas filter, armor...)
      let lvl = this.upgradeLevel(u.id);
      while (lvl > 0) {
        const below = this._statsOf({ ...this.meta.upgrades, [u.id]: lvl - 1 }, this.meta.perks, this.meta.artifacts)[u.stat];
        const at = this._statsOf(this.meta.upgrades, this.meta.perks, this.meta.artifacts)[u.stat];
        if (Math.abs(at - below) > 1e-9) break;
        if (lvl === 1 && UPGRADES.some((x) => x.requires?.includes(u.id) && this.upgradeLevel(x.id) > 0)) break; // still unlocks others
        lvl -= 1;
        this.meta.upgrades[u.id] = lvl;
        paid += levelCost(u.cost, lvl);
      }
    }
    if (paid > 0) this.meta.credits += paid;
    return paid;
  }
  atCap(id) {
    const u = this.upgradeDef(id);
    if (!u) return false;
    const lvl = this.upgradeLevel(id);
    if (lvl >= (u.max ?? 1) || !FRACTION_STATS.includes(u.stat)) return false;
    const now = this.stats()[u.stat];
    const next = this._statsOf({ ...this.meta.upgrades, [id]: lvl + 1 }, this.meta.perks, this.meta.artifacts)[u.stat];
    return Math.abs(next - now) <= 1e-9;
  }

  static fromJSON(obj) { return new Game({ save: typeof obj === 'string' ? JSON.parse(obj) : obj }); }
  // A save taken mid-dive carries the dive's haul so far (`dive`); loading it banks that haul as if
  // the pod had surfaced. Meta already holds what the dive changed live (core damage, dive count).
  toJSON() {
    this._flushDug();
    const out = { v: 1, seed: this.seed, droneAcc: this._droneAcc, meta: JSON.parse(JSON.stringify(this.meta)) };
    const dive = this.snapshotDive();
    if (dive) out.dive = dive;
    return out;
  }

  // The part of a running dive that a reload must not lose. Pure data, JSON-safe. null at base.
  snapshotDive() {
    const d = this.dive;
    if (this.phase !== 'dive' || !d || d.over) return null;
    return {
      planet: d.planet, cargo: { ...d.cargo }, cargoCount: d.cargoCount,
      found: { artifacts: [...d.found.artifacts], fossils: [...d.found.fossils], crates: d.found.crates, fuelCells: d.found.fuelCells, fossilCredits: d.found.fossilCredits },
      bounty: d.bounty, maxDepth: d.maxDepth, prevBest: d.prevBest, cells: d.cells, bombsUsed: d.bombsUsed, kills: d.kills,
      time: Math.round(d.time * 10) / 10, coreHit: d.coreHit, coreMax: d.coreMax, oreMult: d.stats.oreMult,
    };
  }

  // Banks a snapshot from snapshotDive() through the same code as surfacing. Sets this.recovered
  // and this.lastHaul (haul.recovered = true). Emits nothing. Returns the haul (null if not a snapshot).
  bankDive(snap) {
    if (!snap || typeof snap !== 'object' || this.phase !== 'base') return null;
    const num = (v) => (Number.isFinite(+v) && +v > 0 ? +v : 0);
    const cargo = {};
    let cargoCount = 0;
    for (const [id, n] of Object.entries(snap.cargo || {})) {
      const c = Math.floor(num(n));
      if (c > 0 && TILES[id]?.kind === 'ore') { cargo[id] = c; cargoCount += c; }
    }
    const f = snap.found || {};
    const ids = (a, list) => (Array.isArray(a) ? a.filter((id) => list.some((x) => x.id === id)) : []);
    const planet = Math.min(Math.max(0, snap.planet | 0), PLANETS.length - 1);
    const d = {
      planet, cargo, cargoCount, lost: {},
      found: { artifacts: ids(f.artifacts, ARTIFACTS), fossils: ids(f.fossils, FOSSILS), crates: num(f.crates), fuelCells: num(f.fuelCells), fossilCredits: num(f.fossilCredits) },
      bounty: num(snap.bounty), maxDepth: num(snap.maxDepth), prevBest: num(snap.prevBest), cells: num(snap.cells),
      bombsUsed: num(snap.bombsUsed), kills: num(snap.kills), time: num(snap.time), coreHit: num(snap.coreHit),
      coreMax: num(snap.coreMax) || this.meta.coreMax[planet],
      stats: { oreMult: num(snap.oreMult) || this.stats().oreMult },
    };
    const haul = this._settle(d, 'surface');
    haul.recovered = true;
    this.lastHaul = haul;
    this.recovered = haul;
    return haul;
  }

  emit(type, data = {}) {
    if (type === 'dug' && this.dive) this._markDug(data.x, data.y);
    this.events.push({ type, ...data });
  }

  // ------------------------------------------------------------ dug map (meta.dug)
  // The bitset of a planet, decoded (cached). Live during a dive; meta.dug[p] is refreshed at the
  // end of each dive and in toJSON(). dugVer bumps on every new bit (the scene keys caches on it).
  dugMap(p = this.meta.planet) {
    const c = this._dug;
    if (c && c.p === p && (c.dirty || c.str === this.meta.dug[p])) return c.bits;
    const str = this.meta.dug[p] || '';
    this._dug = { p, str, bits: decodeDug(str), dirty: false };
    return this._dug.bits;
  }
  _markDug(x, y) {
    const d = this.dive;
    if (!d || y < S_ROWS() || x < 0 || x >= d.cols || y >= d.rows) return;
    const i = (y - S_ROWS()) * d.cols + x;
    let bits = this.dugMap(d.planet);
    if ((i >> 3) >= bits.length) { const grown = new Uint8Array(Math.ceil((d.cols * (d.rows - S_ROWS())) / 8)); grown.set(bits); bits = this._dug.bits = grown; }
    if (d.dugNow) d.dugNow[i] = 1;
    if (bits[i >> 3] & (1 << (i & 7))) return;
    bits[i >> 3] |= 1 << (i & 7);
    this._dug.dirty = true;
    this.dugVer = (this.dugVer || 0) + 1;
  }
  _unmarkDug(x, y) {
    const d = this.dive;
    if (!d || y < S_ROWS() || x < 0 || x >= d.cols || y >= d.rows) return;
    const i = (y - S_ROWS()) * d.cols + x;
    const bits = this.dugMap(d.planet);
    if (d.dugNow) d.dugNow[i] = 0;
    if ((i >> 3) >= bits.length || !(bits[i >> 3] & (1 << (i & 7)))) return;
    bits[i >> 3] &= ~(1 << (i & 7));
    this._dug.dirty = true;
    this.dugVer = (this.dugVer || 0) + 1;
  }
  _flushDug() {
    const c = this._dug;
    if (!c || !c.dirty) return;
    c.str = this.meta.dug[c.p] = encodeDug(c.bits);
    c.dirty = false;
  }
  // Actions drop the events a step already delivered, so game.events right after an action holds
  // exactly that action's events. They also stay until the end of the next step() (see contract).
  _act() { this.events = this.events.slice(this._mark); this._mark = 0; }
  planet() { return PLANETS[this.meta.planet]; }

  // ------------------------------------------------------------ stats
  // BASE_STATS + upgrades + perks + found artifacts (data.js computeStats), with integer stats floored.
  stats() { return this._statsOf(this.meta.upgrades, this.meta.perks, this.meta.artifacts); }
  _statsOf(upgrades, perks, artifacts) {
    const s = computeStats(upgrades, perks, artifacts);
    for (const k of INT_STATS) if (k in s) s[k] = Math.floor(s[k] + 1e-9);
    s.moveTime = Math.max(0.04, s.moveTime);
    s.drillPower = Math.max(0.05, s.drillPower);
    s.fuelDrain = Math.max(0.05, s.fuelDrain);
    s.drillFuel = Math.max(0, s.drillFuel);
    s.bombRadius = Math.max(1, s.bombRadius || 1);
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
    return r;
  }
  upgradeCost(id) {
    const u = this.upgradeDef(id);
    if (!u) return Infinity;
    const l = this.upgradeLevel(id);
    if (l >= (u.max ?? 1) || this.atCap(id)) return Infinity;
    return levelCost(u.cost, l);
  }
  canBuy(id) { return this.phase === 'base' && this.isUnlocked(id) && this.meta.credits >= this.upgradeCost(id); }
  buy(id) {
    this._act();
    if (!this.canBuy(id)) return false;
    this.meta.credits -= this.upgradeCost(id);
    this.meta.upgrades[id] = this.upgradeLevel(id) + 1;
    this.emit('buy', { id, level: this.meta.upgrades[id] });
    return true;
  }
  perkLevel(id) { return this.meta.perks[id] | 0; }
  perkCost(id) {
    const p = PERKS.find((x) => x.id === id);
    return p ? perkCostOf(p, this.perkLevel(id)) : Infinity;
  }
  canBuyPerk(id) { return this.phase === 'base' && this.meta.shards >= this.perkCost(id); }
  buyPerk(id) {
    this._act();
    if (!this.canBuyPerk(id)) return false;
    this.meta.shards -= this.perkCost(id);
    this.meta.perks[id] = this.perkLevel(id) + 1;
    this.emit('perk', { id, level: this.meta.perks[id] });
    return true;
  }

  // ------------------------------------------------------------ drones
  // Credits per second right now: drones x droneRate x best depth (m) on this planet x planet scale.
  droneRate(s = this.dive?.stats || this.stats()) { return this._droneRateOf(s.drones, s.droneRate); }
  // What the drones would earn per second with `extraDrones` more (pure; the shop shows "+X/s" with it).
  droneRateIf(extraDrones = 1, s = this.stats()) { return this._droneRateOf(s.drones + extraDrones, s.droneRate); }
  _droneRateOf(drones, rate) {
    const best = this.meta.bestDepth[this.meta.planet] || 0;
    const p = this.planet();
    return Math.max(0, drones) * rate * best * (p.droneScale ?? p.scale ?? 1);
  }

  // ------------------------------------------------------------ previews (shop tooltips)
  // upgradePreview(id) / perkPreview(id) -> { id, stat, level, max, now, next, delta, text, lines }
  // now/next are the effective stats() values before and after one more level (next null at max), so the
  // tooltip numbers are exactly what the next dive uses. text is one line; lines adds context (fuel burn,
  // drone $/s). Fuel numbers include this planet's drain.
  upgradePreview(id) {
    const u = this.upgradeDef(id);
    if (!u) return null;
    const lvl = this.upgradeLevel(id);
    const next = lvl < (u.max ?? 1) ? { ...this.meta.upgrades, [id]: lvl + 1 } : null;
    return this._preview(u, lvl, next && this._statsOf(next, this.meta.perks, this.meta.artifacts));
  }
  perkPreview(id) {
    const p = PERKS.find((x) => x.id === id);
    if (!p) return null;
    const lvl = this.perkLevel(id);
    const next = lvl < (p.max ?? 1) ? { ...this.meta.perks, [id]: lvl + 1 } : null;
    return this._preview(p, lvl, next && this._statsOf(this.meta.upgrades, next, this.meta.artifacts));
  }
  _preview(def, lvl, nextS) {
    const S0 = this.stats(), stat = def.stat;
    const info = STAT_INFO[stat] || { label: stat, fmt: 'n' };
    const now = S0[stat], next = nextS ? nextS[stat] : null;
    const show = (v) => fmtStat(info, v);
    const rel = next != null && now ? next / now - 1 : 0;
    const relTxt = (info.fmt === 'x' || stat === 'fuelMax' || stat === 'hullMax' || stat === 'cargoMax') && Math.abs(rel) > 1e-9
      ? ` (${rel > 0 ? '+' : ''}${Math.round(rel * 100)}%)` : '';
    let text = next == null ? `${info.label} ${show(now)} (maxed)` : `${info.label} ${show(now)} \u2192 ${show(next)}${relTxt}`;
    const lines = [];
    const drain = PLANETS[this.meta.planet].drain ?? 1;
    const fuelLine = (st) => {
      const idle = st.fuelDrain * drain, dr = (st.fuelDrain + st.drillFuel) * drain;
      return { idle, dr, secsDrill: st.fuelMax / dr, secsIdle: st.fuelMax / idle };
    };
    if (['fuelMax', 'fuelDrain', 'drillFuel'].includes(stat)) {
      const a = fuelLine(S0), b = nextS ? fuelLine(nextS) : null;
      const r = (v) => Math.round(v);
      lines.push(`Burns ${a.idle.toFixed(2)}/s, ${a.dr.toFixed(2)}/s while drilling${b && (b.idle !== a.idle || b.dr !== a.dr) ? ` \u2192 ${b.idle.toFixed(2)}/s, ${b.dr.toFixed(2)}/s` : ''}.`);
      lines.push(`A full tank lasts ${r(a.secsDrill)}-${r(a.secsIdle)} s${b ? ` \u2192 ${r(b.secsDrill)}-${r(b.secsIdle)} s` : ''} (all drilling - no drilling).`);
      if (stat !== 'fuelMax') text = b ? `Full tank lasts ${r(a.secsDrill)} \u2192 ${r(b.secsDrill)} s of drilling` : `${info.label} ${show(now)} (maxed)`;
    }
    if (stat === 'drones' || stat === 'droneRate') {
      const a = this.droneRate(S0), b = nextS ? this.droneRate(nextS) : null;
      const best = this.meta.bestDepth[this.meta.planet] || 0;
      const money = (v) => `$${v < 10 ? v.toFixed(2) : Math.round(v)}/s`;
      text = b != null ? `Drone income ${money(a)} \u2192 ${money(b)} (+${money(b - a)})` : `Drone income ${money(a)} (maxed)`;
      lines.push(best > 0 ? `Pays from your best depth here (${best} m): go deeper and every drone earns more.` : 'Earns from your best depth on this planet: dive first.');
    }
    if (stat === 'fuelLoss') lines.push('Running the tank dry winches you up and drops this share of the cargo, the cheapest first. Surfacing (E) keeps it all.');
    if (stat === 'drillTier') lines.push(`Tier ${Math.round(next ?? now)} cuts ${TILE_IDS.filter((id) => TILES[id].kind === 'bedrock' && (TILES[id].tier ?? 2) <= (next ?? now)).map((id) => TILES[id].name).join(', ') || 'nothing new'}.`);
    return { id: def.id, stat, level: lvl, max: def.max ?? 1, now, next, delta: next == null ? 0 : next - now, rel, text, lines };
  }
  idleCapSeconds(s = this.stats()) { return (s.idleCap ?? WORLD.idleCapHours ?? 2) * 3600; }
  // Offline income since meta.lastSeen, capped (2 h + Uplink Mast). Pays it and moves lastSeen to now.
  idleEarnings(nowMs) {
    const last = this.meta.lastSeen;
    this.meta.lastSeen = nowMs;
    if (!last || !(nowMs > last)) return 0;
    const s = this.stats();
    const secs = Math.min(this.idleCapSeconds(s), (nowMs - last) / 1000);
    const credits = Math.floor(this.droneRate(s) * secs);
    this.meta.credits += credits;
    this.meta.stats.droneCredits += credits;
    this.meta.stats.creditsEarned += credits;
    return credits;
  }
  touch(nowMs) { this.meta.lastSeen = nowMs; }

  // ------------------------------------------------------------ dives
  startDive() {
    this._act();
    if (this.phase !== 'base') return false;
    const m = this.meta;
    const p = m.planet;
    const s = this.stats();
    // Harsher worlds burn fuel faster: PLANETS[].drain scales base and drilling fuel burn for the dive.
    const drain = PLANETS[p].drain ?? 1;
    s.fuelDrain *= drain; s.drillFuel *= drain;
    const seed = hashSeed(this.seed, m.totalDives + 1);
    // The planet's world is persistent: a fixed terrain seed per planet (made on the first dive there,
    // also for old saves) with the dug map carved in. Only ores, pickups, hazards and critters regrow.
    if (!m.worldSeed[p]) m.worldSeed[p] = hashSeed(this.seed, 9001 + p * 31 + (m.endless || 0) * 7919);
    const w = buildWorld(p, m.worldSeed[p], {
      coreHp: m.coreHp[p], coreMax: m.coreMax[p], skipArtifacts: m.artifacts, skipFossils: m.fossils,
      diveSeed: seed, dug: this.dugMap(p),
    });
    const y0 = S_ROWS() - 1;
    const planet = PLANETS[p];
    this.dive = {
      ...w,
      rng: makeRng(hashSeed(seed, 77)),
      pod: { x: w.startX, y: y0, fx: w.startX, fy: y0, dir: 'down', drilling: null, falling: false, move: null, blocked: null },
      diveSeed: seed,
      lastHurt: null,                    // source of the last hull damage (lastHaul.wreckCause on a wreck)
      fuel: s.fuelMax, fuelMax: s.fuelMax, hull: s.hullMax, hullMax: s.hullMax,
      cargo: {}, cargoCount: 0, cargoMax: s.cargoMax,
      bombs: s.bombs, time: 0, depth: 0, maxDepth: 0,
      coreHit: 0, coreMax: m.coreMax[p],
      found: { artifacts: [], fossils: [], crates: 0, fuelCells: 0, fossilCredits: 0 },
      bounty: 0, cells: 0, bombsUsed: 0, lost: {}, kills: 0,
      reserve: s.reserveFuel || 0,      // reserve fuel still available this dive
      thaw: [],                          // [{ i, t }] drilled ice cells waiting to refreeze
      danger: planet.danger ?? 1, scale: planet.scale ?? 1,
      over: false, reason: null,
      prevBest: m.bestDepth[p] || 0,
      flags: { lowFuel: false, lowHull: false, record: false },
      stats: s,
      _heatAcc: 0, _heatT: 0, _coreAcc: 0, _coreT: 0, _blocked: -1,
      dugNow: new Uint8Array(w.cols * (w.rows - S_ROWS())), // ground cells dug or passed this dive (1 per cell)
    };
    m.dives += 1;
    m.totalDives += 1;
    this.phase = 'dive';
    this.input = null;
    this.reveal();
    this.emit('dive-start', { planet: p });
    return true;
  }

  setInput(dir) { this.input = typeof dir === 'string' && DIRS[dir] ? dir : null; }

  idx(x, y) { return y * this.dive.cols + x; }
  inb(x, y) { return x >= 0 && x < this.dive.cols && y >= 0 && y < this.dive.rows; }
  tileAt(x, y) { return this.inb(x, y) ? TILE_IDS[this.dive.grid[this.idx(x, y)]] : null; }
  critterAt(x, y) {
    const cs = this.dive.critters;
    for (let k = 0; k < cs.length; k++) if (cs[k].x === x && cs[k].y === y) return cs[k];
    return null;
  }
  // Artifact or fossil id buried in a cell (null if none).
  itemAt(x, y) { return (this.dive && this.dive.items[this.idx(x, y)]) || null; }

  // Radar: everything within `radar` cells; ores within radar + oreSense; artifacts and fossils within artifactSense.
  reveal() {
    const d = this.dive, { x, y } = d.pod, s = d.stats;
    const r = s.radar, ro = r + (s.oreSense || 0), ra = s.artifactSense || 0;
    const R = Math.max(r, ro, ra);
    for (let dy = -R; dy <= R; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= d.rows) continue;
      for (let dx = -R; dx <= R; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= d.cols) continue;
        const i = yy * d.cols + xx;
        if (d.seen[i]) continue;
        const q = dx * dx + dy * dy;
        if (q <= r * r + r) { d.seen[i] = 1; continue; }
        const k = KIND[d.grid[i]];
        if (k === 'ore' && q <= ro * ro + ro) d.seen[i] = 1;
        else if ((k === 'artifact' || k === 'fossil') && q <= ra * ra + ra) d.seen[i] = 1;
      }
    }
  }

  surface() {
    this._act();
    if (this.phase !== 'dive' || !this.dive || this.dive.over) return false;
    this.endDive('surface');
    return true;
  }

  // ------------------------------------------------------------ step
  // Advances the simulation. dt larger than WORLD.step is split into fixed sub-steps.
  step(dt = WORLD.step) {
    this.events = this.events.slice(this._mark); // keep only events queued by actions since the last step
    const n = dt > WORLD.step * 1.5 ? Math.ceil(dt / WORLD.step - 1e-9) : 1;
    const h = dt / n;
    for (let k = 0; k < n; k++) {
      this.stepDrones(h);
      if (this.phase === 'dive' && this.dive && !this.dive.over) this.stepDive(h);
    }
    this._mark = this.events.length;
  }

  stepDrones(dt) {
    const rate = this.droneRate();
    if (rate <= 0) { this._droneTimer = 0; return; }
    this._droneAcc += rate * dt;
    this._droneTimer += dt;
    if (this._droneTimer >= 1) {
      this._droneTimer -= 1;
      const c = Math.floor(this._droneAcc);
      if (c > 0) {
        this._droneAcc -= c;
        this.meta.credits += c;
        this.meta.stats.droneCredits += c;
        this.meta.stats.creditsEarned += c;
        this.emit('drone-income', { credits: c });
      }
    }
  }

  stepDive(dt) {
    const d = this.dive, s = d.stats, pod = d.pod;
    this._dt = dt;
    d.time += dt;
    // fuel
    d.fuel -= (s.fuelDrain + (pod.drilling ? s.drillFuel : 0)) * dt;
    if (d.flags.lowFuel && d.fuel > d.fuelMax * 0.35) d.flags.lowFuel = false;
    if (!d.flags.lowFuel && d.fuel <= d.fuelMax * LOW_FUEL) { d.flags.lowFuel = true; this.emit('low-fuel'); }
    if (d.fuel <= 0) {
      if (d.reserve > 0) {
        const amount = d.reserve;
        d.reserve = 0;
        d.fuel = Math.min(d.fuelMax, Math.max(0, d.fuel) + amount);
        this.emit('fuel-reserve', { amount });
      } else { d.fuel = 0; this.endDive('fuel'); return; }
    }
    // hull regen
    if (s.hullRegen > 0 && d.hull < d.hullMax) {
      d.hull = Math.min(d.hullMax, d.hull + s.hullRegen * dt);
      if (d.flags.lowHull && d.hull > d.hullMax * 0.4) d.flags.lowHull = false;
    }

    this.stepPod(dt);
    if (d.over) return;
    this.stepHeat(dt);
    if (d.over) return;
    this.stepCritters(dt);
    if (d.over) return;
    this.stepIce(dt);
    if (d.over) return;
    this.stepCore(dt);
    // smooth position
    if (pod.move) {
      const mv = pod.move, k = Math.min(1, mv.t / mv.total);
      pod.fx = mv.fx + (pod.x - mv.fx) * k;
      pod.fy = mv.fy + (pod.y - mv.fy) * k;
    } else { pod.fx = pod.x; pod.fy = pod.y; }
  }

  // Can the pod act on (x, y) by drilling? (false for lava, high-tier bedrock, the floor, outside)
  // The undrillable floor: the last row, and every non-core cell from the core's top row down.
  isFloor(x, y) {
    const d = this.dive;
    if (y >= d.rows - 1) return true;
    return d.coreTop != null && y >= d.coreTop && d.grid[this.idx(x, y)] === d.floorI;
  }

  drillable(x, y) {
    const d = this.dive;
    if (!this.inb(x, y) || this.isFloor(x, y)) return false;
    return canDrillTile(tileOf(d.grid[this.idx(x, y)]), d.stats);
  }

  stepPod(dt) {
    const d = this.dive, s = d.stats, pod = d.pod;
    if (pod.move) {
      pod.move.t += dt;
      if (pod.move.t < pod.move.total) return;
      pod.fx = pod.x; pod.fy = pod.y;
      pod.move = null;
    }
    const empty = (x, y) => this.inb(x, y) && d.grid[this.idx(x, y)] === EMPTY && !this.critterAt(x, y);
    const inp = this.input;
    const below = empty(pod.x, pod.y + 1);
    // Holding left, right or up onto something the pod can act on keeps it from falling
    // (flying through open tunnels, or clinging to a wall while drilling sideways).
    let hold = false;
    if (inp && inp !== 'down') {
      const [dx, dy] = DIRS[inp];
      const tx = pod.x + dx, ty = pod.y + dy;
      if (this.inb(tx, ty)) {
        if (this.critterAt(tx, ty) || d.grid[this.idx(tx, ty)] === EMPTY) hold = true;
        else if (this.drillable(tx, ty)) hold = true;
      }
    }
    // After flying up the pod hovers where it stopped; only Down, or stepping sideways off, drops it.
    if (inp === 'down') pod.hover = false;
    if (below && !hold && !pod.hover) {
      if (!pod.falling) { pod.falling = true; this.emit('fall', { x: pod.x, y: pod.y }); }
      pod.drilling = null; pod.blocked = null;
      this.moveTo(pod.x, pod.y + 1, 'down', s.moveTime / 2, false);
      return;
    }
    if (pod.falling) { pod.falling = false; this.emit('land', { x: pod.x, y: pod.y }); }
    if (!inp) { pod.drilling = null; pod.blocked = null; d._blocked = -1; return; }
    const [dx, dy] = DIRS[inp];
    const tx = pod.x + dx, ty = pod.y + dy;
    pod.dir = inp;
    if (pod.drilling && (pod.drilling.x !== tx || pod.drilling.y !== ty)) pod.drilling = null;
    if (!this.inb(tx, ty)) return this.block(tx, ty, null);
    const ti = this.idx(tx, ty);
    const crit = this.critterAt(tx, ty);
    if (crit) { d._blocked = -1; pod.blocked = null; this.attackCritter(crit, dt); return; }
    const tid = TILE_IDS[d.grid[ti]];
    const tile = TILES[tid];
    if (tile.kind === 'empty') { d._blocked = -1; pod.blocked = null; pod.drilling = null; this.moveTo(tx, ty, inp, s.moveTime, true); return; }
    if (!this.drillable(tx, ty)) return this.block(tx, ty, tid);
    d._blocked = -1; pod.blocked = null;
    if (tile.kind === 'core') { this.drillCore(tx, ty, dt); return; }
    if (!pod.drilling || pod.drilling.critter || pod.drilling.core) {
      // drilling up (into the cell above) is slower: WORLD.upDrill x the normal drill time
      const total = Math.max(0.03, ((tile.hard ?? 1) / s.drillPower) * (inp === 'up' ? (WORLD.upDrill ?? 1.5) : 1));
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

  // Pushing into something the drill cannot cut: no drilling, no drilling fuel, no progress.
  // 'blocked' fires once per contact (again only after the input lets go or turns elsewhere), and
  // pod.blocked holds the same info while the pod keeps pushing (null otherwise).
  block(x, y, tile) {
    const d = this.dive;
    const key = this.inb(x, y) ? this.idx(x, y) : -2 - (x + 1) - (y + 1) * 1000;
    d.pod.drilling = null;
    const info = this.blockInfo(x, y, tile);
    d.pod.blocked = info;
    if (d._blocked === key) return;
    d._blocked = key;
    this.emit('blocked', info);
  }
  // Why (x, y) cannot be drilled: { x, y, tile, reason, need, bomb }.
  //  reason 'tier' (bedrock above drillTier; need = the upgrade name that cuts it, e.g. 'Diamond Bit'),
  //  'lava' (lava or acid: never drillable), 'floor' (the world floor around the core), 'edge' (map edge).
  //  bomb = true when a bomb would clear it.
  blockInfo(x, y, tile = this.tileAt(x, y)) {
    const d = this.dive, s = d.stats;
    const t = tile ? TILES[tile] : null;
    let reason = 'edge', need = null, bomb = false;
    if (this.inb(x, y) && this.isFloor(x, y)) reason = 'floor';
    else if (t && t.kind === 'lava') reason = 'lava';
    else if (t && t.kind === 'bedrock') {
      reason = 'tier';
      const tier = t.tier ?? 2;
      need = tierUpgradeName(tier);
      bomb = (s.drillTier + 1 + (s.bombTier || 0)) >= tier;
    }
    return { x, y, tile: tile ?? null, reason, need, bomb };
  }

  moveTo(x, y, dir, time, emitMove) {
    const d = this.dive, pod = d.pod;
    pod.move = { fx: pod.fx, fy: pod.fy, t: 0, total: time };
    pod.x = x; pod.y = y;
    pod.hover = dir === 'up';
    if (dir !== 'down' || !pod.falling) pod.dir = dir;
    if (emitMove) this.emit('move', { x, y, dir });
    this._markDug(x, y);
    this.reveal();
    // The core sits at the planet's full depth: nothing reads deeper than that.
    d.depth = Math.min(depthOfRow(y), coreDepth(d.planet));
    if (d.depth > d.maxDepth) {
      d.maxDepth = d.depth;
      if (!d.flags.record && d.prevBest > 0 && d.maxDepth > d.prevBest) { d.flags.record = true; this.emit('depth-record', { depth: d.maxDepth }); }
    }
  }

  // Removes a cell's tile and applies what it held. byPod: the pod drilled it (vs a bomb or a blast).
  digCell(x, y, byPod) {
    const d = this.dive, s = d.stats, i = this.idx(x, y);
    const tid = TILE_IDS[d.grid[i]];
    const tile = TILES[tid];
    if (!tile || tile.kind === 'empty' || tile.kind === 'core' || tile.kind === 'lava') return;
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
        const amount = Math.round((tile.fuel ?? 20) * (s.fuelCellBonus ?? 1));
        d.fuel = Math.min(d.fuelMax, d.fuel + amount);
        d.found.fuelCells += 1;
        this.emit('fuel-cell', { x, y, amount });
        break;
      }
      case 'crate': {
        const [lo, hi] = tile.credits || [10, 30];
        const credits = Math.round(d.rng.int(lo, hi) * (s.crateBonus ?? 1));
        d.found.crates += credits;
        this.emit('crate', { x, y, credits });
        break;
      }
      case 'fossil': {
        const id = d.items[i];
        delete d.items[i];
        const f = FOSSILS.find((q) => q.id === id);
        const credits = Math.round((f?.credits ?? 0) * (s.fossilBonus ?? 1));
        if (id && !d.found.fossils.includes(id)) { d.found.fossils.push(id); d.found.fossilCredits += credits; }
        this.emit('fossil', { x, y, id, credits });
        break;
      }
      case 'artifact': {
        const id = d.items[i];
        delete d.items[i];
        if (id && !d.found.artifacts.includes(id)) d.found.artifacts.push(id);
        this.emit('artifact', { x, y, id });
        break;
      }
      case 'gas': this.explodeGas(x, y, tile, byPod ? 1 : 0.5); break;
      case 'ice': if (tile.refreeze > 0) d.thaw.push({ i, t: tile.refreeze, tile: TIDX[tid] }); break;
      default:
        if (tile.dmg && byPod) this.hurt(Math.round(tile.dmg * d.danger), tid);
    }
  }

  // A gas (or spore) pocket bursts: damages the pod if it is next to it, chains to touching pockets,
  // and blows out some dirt around it.
  explodeGas(x, y, tile, scale = 1) {
    const d = this.dive, s = d.stats, pod = d.pod;
    const near = Math.abs(pod.x - x) <= 1 && Math.abs(pod.y - y) <= 1;
    const dmg = near ? Math.round((tile.dmg ?? 20) * d.danger * scale * (1 - s.gasFilter)) : 0;
    this.emit('gas', { x, y, dmg, tile: TILE_IDS.find((id) => TILES[id] === tile) });
    const chain = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if ((!dx && !dy) || !this.inb(nx, ny) || this.isFloor(nx, ny) || (nx === pod.x && ny === pod.y)) continue;
      const k = KIND[d.grid[this.idx(nx, ny)]];
      if (k === 'gas') chain.push([nx, ny]);
      else if (k === 'dirt' && d.rng.next() < 0.55) this.digCell(nx, ny, false);
    }
    if (dmg > 0) this.hurt(dmg, TILE_IDS.find((id) => TILES[id] === tile) || 'gas', { x, y });
    for (const [cx, cy] of chain) {
      if (d.over) return;
      const ci = this.idx(cx, cy);
      if (KIND[d.grid[ci]] !== 'gas') continue;
      const ctid = TILE_IDS[d.grid[ci]];
      d.grid[ci] = EMPTY; d.hp[ci] = 1;
      this.emit('dug', { x: cx, y: cy, tile: ctid });
      this.explodeGas(cx, cy, TILES[ctid], 0.5);
    }
  }

  // Hull damage with a cause. source: a tile id ('gas', 'spore'), 'critter:<type>' (e.g. 'critter:burrower'),
  // and for heat 'lava' / 'acid' (heat ticks emit 'heat' {dmg, source}, not 'hurt'). Kept in dive.lastHurt.
  hurt(dmg, source, extra = {}) {
    const d = this.dive;
    if (!d || d.over || !(dmg > 0)) return;
    d.hull = Math.max(0, d.hull - dmg);
    d.lastHurt = source;
    this.emit('hurt', { dmg, source, ...extra });
    this.checkHull();
  }
  checkHull() {
    const d = this.dive;
    if (!d.flags.lowHull && d.hull <= d.hullMax * LOW_HULL && d.hull > 0) { d.flags.lowHull = true; this.emit('low-hull'); }
    if (d.hull <= 0) this.endDive('wreck');
  }

  // Lava and acid burn while the pod is next to them (diagonals at half heat). Emits 'heat' every 0.25 s.
  stepHeat(dt) {
    const d = this.dive, s = d.stats, { x, y } = d.pod;
    let heat = 0, src = d._heatSrc || 'lava';
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if ((!dx && !dy) || !this.inb(x + dx, y + dy)) continue;
      const gi = d.grid[this.idx(x + dx, y + dy)];
      const t = tileOf(gi);
      const h = t.heat ? ((dx && dy) ? t.heat * 0.5 : t.heat) : 0;
      if (h > heat) { heat = h; src = TILE_IDS[gi]; }
    }
    if (heat <= 0) {
      if (d._heatAcc > 0) this.emit('heat', { dmg: Math.round(d._heatAcc * 10) / 10, source: src });
      d._heatT = 0; d._heatAcc = 0;
      return;
    }
    const dmg = heat * d.danger * (1 - s.heatShield) * dt;
    if (dmg <= 0) return;
    d.hull = Math.max(0, d.hull - dmg);
    d._heatSrc = src;
    d.lastHurt = src;
    d._heatAcc += dmg;
    d._heatT += dt;
    if (d._heatT >= 0.25 || d.hull <= 0) {
      this.emit('heat', { dmg: Math.round(d._heatAcc * 10) / 10, source: src });
      d._heatAcc = 0; d._heatT = 0;
    }
    this.checkHull();
  }

  // Drilled ice grows back after tile.refreeze seconds unless the pod or a critter is in the cell.
  stepIce(dt) {
    const d = this.dive;
    if (!d.thaw.length) return;
    for (let k = d.thaw.length - 1; k >= 0; k--) {
      const t = d.thaw[k];
      t.t -= dt;
      if (t.t > 0) continue;
      const x = t.i % d.cols, y = (t.i / d.cols) | 0;
      if (d.grid[t.i] !== EMPTY) { d.thaw.splice(k, 1); continue; }
      const blocked = (d.pod.x === x && d.pod.y === y) || (d.pod.move && Math.abs(d.pod.fx - x) < 1 && Math.abs(d.pod.fy - y) < 1) || this.critterAt(x, y);
      if (blocked) { t.t = 1; continue; }
      d.grid[t.i] = t.tile;
      d.hp[t.i] = 1;
      d.thaw.splice(k, 1);
      this._unmarkDug(x, y); // the world is solid there again: keep the dug map true to the grid
      this.emit('refreeze', { x, y, tile: TILE_IDS[t.tile] });
    }
  }

  drillCore(x, y, dt) {
    const d = this.dive, s = d.stats, m = this.meta, p = d.planet;
    const pod = d.pod;
    if (!pod.drilling || !pod.drilling.core) {
      pod.drilling = { x, y, t: 0, total: Infinity, tile: TILE_IDS[d.grid[this.idx(x, y)]], core: true };
      this.emit('drill-start', { x, y, tile: pod.drilling.tile });
    }
    pod.drilling.x = x; pod.drilling.y = y;
    pod.drilling.t += dt;
    this.damageCore(s.drillPower * dt * s.coreDmg * this.coreMult());
    if (!d.over) this.emit('drill', { x, y, tile: pod.drilling.tile, progress: 1 - m.coreHp[p] / d.coreMax });
  }

  // The core fights back. Once the pod is near it beats: CORE_BEAT.calm s, then CORE_BEAT.warn s of
  // warning ('core-warn'), then a heat pulse ('core-pulse') that hurts a pod touching it for
  // CORE_BEAT.hurt x hullMax, then CORE_BEAT.open s with its seams exposed ('core-open'): drilling or a
  // bomb then does CORE_BEAT.mult x damage. d.coreBeat = { phase: 'calm'|'warn'|'open', t, k (0..1 in phase) }.
  stepCore(dt) {
    const d = this.dive, m = this.meta, p = d.planet;
    if (!d.coreCells || !d.coreCells.length || !(m.coreHp[p] > 0)) { d.coreBeat = null; return; }
    const pod = d.pod;
    if (!d.coreBeat) {
      if (pod.y < d.coreTop - CORE_BEAT.wake) return;
      d.coreBeat = { phase: 'calm', t: 0, k: 0 };
      this.emit('core-wake', {});
    }
    const b = d.coreBeat, len = CORE_BEAT[b.phase];
    b.t += dt;
    if (b.t >= len) {
      b.t -= len;
      if (b.phase === 'calm') { b.phase = 'warn'; this.emit('core-warn', { time: CORE_BEAT.warn }); }
      else if (b.phase === 'warn') {
        b.phase = 'open';
        const hit = this.touchingCore();
        this.emit('core-pulse', { hit });
        if (hit) this.hurt(Math.max(1, Math.round(CORE_BEAT.hurt * d.hullMax)), 'core');
        if (d.over) return;
        this.emit('core-open', { time: CORE_BEAT.open, mult: CORE_BEAT.mult });
      } else b.phase = 'calm';
    }
    b.k = Math.min(1, b.t / CORE_BEAT[b.phase]);
  }
  touchingCore() {
    const d = this.dive, pod = d.pod;
    for (const i of d.coreCells) {
      const x = i % d.cols, y = (i / d.cols) | 0;
      if (Math.abs(x - pod.x) <= 1 && Math.abs(y - pod.y) <= 1) return true;
    }
    return false;
  }
  coreMult() { const b = this.dive?.coreBeat; return b && b.phase === 'open' ? CORE_BEAT.mult : 1; }

  damageCore(dmg, force = false) {
    const d = this.dive, m = this.meta, p = d.planet;
    if (m.coreHp[p] <= 0 || !(dmg > 0)) return;
    dmg = Math.min(dmg, m.coreHp[p]);
    m.coreHp[p] -= dmg;
    d.coreHit += dmg;
    d._coreAcc += dmg;
    d._coreT += this._dt || WORLD.step;
    const frac = Math.max(0, m.coreHp[p] / d.coreMax);
    for (const i of d.coreCells) d.hp[i] = frac;
    const cracked = m.coreHp[p] <= 1e-6;
    if (force || d._coreT >= 0.1 || cracked) {
      this.emit('core-hit', { dmg: Math.round(d._coreAcc * 10) / 10, hp: Math.max(0, cracked ? 0 : m.coreHp[p]), max: d.coreMax });
      d._coreAcc = 0; d._coreT = 0;
    }
    if (cracked) {
      m.coreHp[p] = 0;
      for (const i of d.coreCells) { d.grid[i] = EMPTY; d.hp[i] = 1; this._markDug(i % d.cols, (i / d.cols) | 0); }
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
    pod.drilling.x = c.x; pod.drilling.y = c.y;
    const dmg = Math.min(c.hp, s.drillPower * dt);
    c.hp -= dmg;
    pod.drilling.t += dt;
    this.emit('critter-hit', { id: c.id, x: c.x, y: c.y, dmg, critter: c.type, hp: Math.max(0, c.hp), max: c.maxHp });
    if (c.hp <= 1e-9) this.killCritter(c);
  }

  killCritter(c) {
    const d = this.dive, s = d.stats;
    const def = CRITTERS[c.type] || {};
    const bounty = Math.round((def.bounty ?? 10) * (s.bounty ?? 1));
    d.bounty += bounty;
    d.kills += 1;
    d.critters = d.critters.filter((q) => q !== c);
    if (d.pod.drilling?.critter === c.id) d.pod.drilling = null;
    this.meta.stats.crittersKilled += 1;
    this.emit('critter-kill', { id: c.id, critter: c.type, x: c.x, y: c.y, bounty });
  }

  // Critters wander slowly, hunt the pod within `sense` cells (tunnelling through def.through kinds),
  // and bite on contact every def.hitCooldown seconds.
  stepCritters(dt) {
    const d = this.dive, s = d.stats, pod = d.pod;
    const S = S_ROWS();
    for (const c of d.critters) {
      const def = CRITTERS[c.type] || {};
      const through = def.through || ['dirt', 'empty'];
      c.hitCd = Math.max(0, c.hitCd - dt);
      const dist = Math.abs(c.x - pod.x) + Math.abs(c.y - pod.y);
      const sensing = dist <= (def.sense ?? 6);
      c.acc += dt * (def.speed ?? 1) * (sensing ? 1 : 0.3);
      if (c.acc >= 1 && dist > 1) {
        c.acc -= 1;
        let opts;
        if (sensing) {
          const sx = Math.sign(pod.x - c.x), sy = Math.sign(pod.y - c.y);
          const ax = [sx, 0], ay = [0, sy];
          opts = (Math.abs(pod.x - c.x) >= Math.abs(pod.y - c.y) ? [ax, ay] : [ay, ax]).filter(([a, b]) => a || b);
        } else {
          opts = [d.rng.pick(STEP4)];
        }
        for (const [mx, my] of opts) {
          const nx = c.x + mx, ny = c.y + my;
          if (!this.inb(nx, ny) || ny < S + 2 || this.isFloor(nx, ny)) continue;
          if (nx === pod.x && ny === pod.y) continue;
          if (d.critters.some((o) => o !== c && o.x === nx && o.y === ny)) continue;
          const ni = this.idx(nx, ny);
          const k = KIND[d.grid[ni]];
          if (!through.includes(k)) continue;
          if (k === 'dirt' || k === 'ice') { d.grid[ni] = EMPTY; d.hp[ni] = 1; }
          c.x = nx; c.y = ny;
          c.dir = mx < 0 ? 'left' : mx > 0 ? 'right' : my < 0 ? 'up' : 'down';
          this.emit('critter-move', { id: c.id, x: nx, y: ny, dir: c.dir });
          break;
        }
      }
      c.fx += (c.x - c.fx) * Math.min(1, dt * 10);
      c.fy += (c.y - c.fy) * Math.min(1, dt * 10);
      if (Math.abs(c.x - pod.x) + Math.abs(c.y - pod.y) <= 1 && c.hitCd <= 0) {
        c.hitCd = def.hitCooldown ?? 1;
        if (c.x !== pod.x) c.dir = c.x < pod.x ? 'right' : 'left';
        const dmg = Math.round((def.dmg ?? 8) * d.danger * (1 - s.armor) * 10) / 10;
        this.hurt(dmg, `critter:${c.type}`, { id: c.id, critter: c.type, x: c.x, y: c.y });
        if (d.over) return;
      }
    }
  }

  // A bomb clears the (2r+1)^2 square around the pod: every tile except lava, bedrock above
  // drillTier + 1 + bombTier (a bomb always reaches one tier past the drill), the core (which takes max(10, bombCore x its HP) instead) and the floor. Gas is vented safely; ores, pickups and relics are collected.
  bomb() {
    this._act();
    if (this.phase !== 'dive' || !this.dive || this.dive.over) return false;
    const d = this.dive, s = d.stats, pod = d.pod;
    if (d.bombs <= 0) return false;
    d.bombs -= 1;
    d.bombsUsed += 1;
    const r = Math.max(1, s.bombRadius ?? 1);
    this.emit('bomb', { x: pod.x, y: pod.y, r });
    let coreTouched = false, lavaAt = null;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = pod.x + dx, y = pod.y + dy;
      if (!this.inb(x, y) || (!dx && !dy) || this.isFloor(x, y)) continue;
      const i = this.idx(x, y);
      const c = this.critterAt(x, y);
      if (c) this.killCritter(c);
      const k = KIND[d.grid[i]];
      if (k === 'lava') { lavaAt = lavaAt || { x, y, tile: TILE_IDS[d.grid[i]] }; continue; }
      if (k === 'empty') continue;
      if (k === 'core') { coreTouched = true; continue; }
      if (k === 'bedrock' && (s.drillTier + 1 + (s.bombTier || 0)) < (tileOf(d.grid[i]).tier ?? 2)) continue;
      if (k === 'gas') { const tid = TILE_IDS[d.grid[i]]; d.grid[i] = EMPTY; d.hp[i] = 1; d.cells += 1; this.emit('dug', { x, y, tile: tid }); continue; }
      this.digCell(x, y, false);
      if (d.over) return true;
    }
    if (coreTouched) {
      // a fixed share of the core (not scaled by Core Breaker, or late bomb stacks would skip the fight)
      const chunk = Math.max(10, (s.bombCore ?? 0.03) * d.coreMax);
      this.damageCore(chunk, true);
    }
    // lava never breaks, not even to a bomb: say so instead of letting the player try again
    if (lavaAt && !d.over) this.emit('blocked', { ...lavaAt, reason: 'lava', need: null, bomb: false, byBomb: true });
    pod.drilling = null;
    if (!d.over) this.reveal();
    return true;
  }

  // ------------------------------------------------------------ dive end
  endDive(reason) {
    const d = this.dive, m = this.meta;
    if (!d || d.over) return;
    const s = d.stats, p = d.planet;
    d.over = true;
    d.reason = reason;
    d.pod.drilling = null;
    if (reason === 'wreck' || reason === 'fuel') {
      // wreck: lose (1 - wreckKeep) of the pieces, rounded up: a fair share of each ore, the rest from the cheapest.
      // fuel (emergency winch): lose fuelLoss of the pieces, rounded up, the cheapest first (the most valuable last).
      const wreck = reason === 'wreck';
      let toLose = Math.ceil(d.cargoCount * (wreck ? 1 - (s.wreckKeep ?? 0.5) : (s.fuelLoss ?? 0)) - 1e-9);
      const ids = Object.keys(d.cargo).sort((a, b) => (TILES[a].value ?? 0) - (TILES[b].value ?? 0));
      const frac = d.cargoCount ? toLose / d.cargoCount : 0;
      const lose = (id, n) => { if (n <= 0) return; d.lost[id] = (d.lost[id] || 0) + n; d.cargo[id] -= n; d.cargoCount -= n; toLose -= n; };
      if (wreck) for (const id of ids) lose(id, Math.min(toLose, Math.floor(d.cargo[id] * frac)));
      for (const id of ids) lose(id, Math.min(toLose, d.cargo[id]));
      for (const id of ids) if (d.cargo[id] <= 0) delete d.cargo[id];
      if (wreck) m.stats.wrecks += 1;
    }
    this.lastHaul = this._settle(d, reason);
    this._flushDug();
    this.lastDive = d;
    this.dive = null;
    this.phase = 'base';
    this.input = null;
    this.emit('dive-end', { reason, haul: this.lastHaul });
  }

  // Sells a finished dive's haul into meta and returns the haul summary (endDive and bankDive).
  _settle(d, reason) {
    const m = this.meta, s = d.stats, p = d.planet;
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
      shards = m.endless > 0 ? (ENDLESS.shards ?? 6) : (PLANETS[p].core.shards ?? 1);
      m.shards += shards;
    }
    return {
      reason, planet: p, ore, oreCredits,
      crateCredits: d.found.crates, fossilCredits: d.found.fossilCredits, bounty: d.bounty, total,
      lost: d.lost, depth: d.maxDepth, prevBest: d.prevBest, record,
      lostCount: Object.values(d.lost || {}).reduce((a, n) => a + n, 0),
      lostValue: Object.entries(d.lost || {}).reduce((a, [id, n]) => a + Math.round(n * (TILES[id]?.value ?? 0) * (s.oreMult ?? 1)), 0),
      lostReason: Object.keys(d.lost || {}).length ? reason : null,
      wreckCause: reason === 'wreck' ? (d.lastHurt || null) : null,
      artifacts: [...d.found.artifacts], fossils: [...d.found.fossils],
      coreDamage: Math.round(d.coreHit), cracked: reason === 'core', shards,
      coreHp: m.coreHp[p], coreMax: d.coreMax,
      time: Math.round(d.time * 10) / 10, fuelCells: d.found.fuelCells, kills: d.kills, cells: d.cells,
      endless: m.endless,
    };
  }

  // ------------------------------------------------------------ planets
  canLaunch() { return this.phase === 'base' && !!this.meta.cracked[this.meta.planet]; }
  // Next planet; from the last planet: the win (first time) and then endless loops on ENDLESS.planet,
  // each with a core of hp x ENDLESS.coreHp^n.
  launch() {
    this._act();
    if (!this.canLaunch()) return false;
    const m = this.meta, n = PLANETS.length;
    if (!m.won && m.planet < n - 1) {
      m.planet += 1;
      m.dives = 0;
      m.dug[m.planet] = ''; m.worldSeed[m.planet] = 0; this._dug = null; this.lastDive = null;
      this.emit('launch', { planet: m.planet });
      return true;
    }
    const first = !m.won;
    if (first) { m.won = true; m.wonAtDives = m.totalDives; }
    m.endless = (m.endless || 0) + 1;
    const ep = Math.min(n - 1, Math.max(0, ENDLESS.planet ?? n - 1));
    m.planet = ep;
    const max = Math.round(PLANETS[ep].core.hp * Math.pow(ENDLESS.coreHp ?? 1.5, m.endless));
    m.coreMax[ep] = max;
    m.coreHp[ep] = max;
    m.cracked[ep] = false;
    m.dives = 0;
    m.dug[ep] = ''; m.worldSeed[ep] = 0; this._dug = null; this.lastDive = null;
    if (first) this.emit('win', { dives: m.totalDives });
    else this.emit('launch', { planet: ep, endless: m.endless });
    return true;
  }
}
