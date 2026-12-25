// Playtest bot for Core Sample. Plays the real mechanic the way a decent player would.
// Used by tests/playtest.mjs (whole campaigns in Node) and tests/smoke.mjs (real clicks in a browser).
//
// At base, shop(game) returns the actions to take in order:
//   {type:'buy', id} {type:'perk', id} {type:'launch'} {type:'dive'}
// During a dive, decide(game, dt) returns one of:
//   {type:'input', dir} (dir = 'left'|'right'|'down'|'up'|null) {type:'bomb'} {type:'surface'} or null (no change)
//
// Dive play: a Dijkstra search over a window of the grid below the pod, weighting each cell by the
// time it takes to drill (hard / drillPower) plus hazards. It heads for the best visible target
// (seen ores by value over time, fuel cells when low, crates, fossils, artifacts), otherwise deeper
// toward the core, and drills the core once it is in reach. Paths are cached and re-planned only
// when the pod reaches a new cell, so hundreds of dives run in Node in seconds.
import { TILES, TILE_IDS, UPGRADES, PERKS, WORLD } from './data.js';
import { makeRng } from './rng.js';

const KIND = TILE_IDS.map((id) => (TILES[id] && TILES[id].kind) || 'empty');
const HARD = TILE_IDS.map((id) => {
  const h = TILES[id] && TILES[id].hard;
  return typeof h === 'number' ? h : 1;
});
const WINDOW = 34;          // rows searched below the pod
const UPWIN = 4;            // rows searched above the pod (the pod can drill up, slower)
const REPLAN_MOVES = 3;     // re-plan every N cells entered along a path (sooner if knocked off it)
const DIRS = [['down', 0, 1], ['left', -1, 0], ['right', 1, 0], ['up', 0, -1]];
const UP_DRILL = WORLD.upDrill || 1.5;

// Stat weights for the shop: how much a level of an upgrade that raises this stat is worth.
const STAT_WEIGHT = {
  drillPower: 4, fuelMax: 4, cargoMax: 3.2, drillTier: 2, hullMax: 1.4, radar: 1.4, moveTime: 1.2,
  oreMult: 3, coreDmg: 2.2, drones: 1.6, droneRate: 1.2, bombs: 1.0, bombRadius: 0.5, heatShield: 1.2,
  gasFilter: 1.0, armor: 1.0, critterArmor: 1.0, bounty: 0.4, fuelCellBonus: 0.8, crateBonus: 0.6,
  wreckKeep: 0.6, fuelDrain: 2.5, drillFuel: 1.2, fuelLoss: 0.3, reserveFuel: 0.6, idleCap: 0.3,
};

// Tiny binary heap keyed by float priority, storing integer node ids.
class Heap {
  constructor(n) { this.k = new Float64Array(n * 4); this.v = new Int32Array(n * 4); this.n = 0; }
  clear() { this.n = 0; }
  push(key, val) {
    if (this.n >= this.k.length) { const k = new Float64Array(this.k.length * 2); k.set(this.k); this.k = k; const v = new Int32Array(this.v.length * 2); v.set(this.v); this.v = v; }
    let i = this.n++;
    const K = this.k; const V = this.v;
    while (i > 0) { const p = (i - 1) >> 1; if (K[p] <= key) break; K[i] = K[p]; V[i] = V[p]; i = p; }
    K[i] = key; V[i] = val;
  }
  pop() {
    const K = this.k; const V = this.v;
    const top = V[0]; const last = --this.n;
    if (last > 0) {
      const key = K[last]; const val = V[last];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1; if (c >= last) break;
        if (c + 1 < last && K[c + 1] < K[c]) c++;
        if (K[c] >= key) break;
        K[i] = K[c]; V[i] = V[c]; i = c;
      }
      K[i] = key; V[i] = val;
    }
    return top;
  }
  topKey() { return this.k[0]; }
}

export class Bot {
  constructor({ playing = true, seed = 1 } = {}) {
    this.playing = playing; // false = the idle player, who never acts
    this.rng = makeRng(seed);
    this.needTier = 0;      // drill tier we found blocking our way down (shop saves for it)
    this.resetDive();
  }

  resetDive() {
    this.diveRef = null;
    this.path = null;       // array of cell indices from the pod to the target
    this.pathAt = -1;       // pod cell index when the path was planned
    this.moves = 0;
    this.target = null;
    this.lastCell = -1;
    this.stuck = 0;
    this.bombCool = 0;
    this.lastDir = null;
    this.sincePlan = 0;
    this.planCargo = -1;
    this.goalSolid = false;
  }

  // ---------------------------------------------------------------- base
  // Returns the actions to take at base, in order. Simulates them on a copy so costs chain right.
  shop(game) {
    if (!this.playing || game.phase !== 'base') return [];
    const acts = [];
    const m = game.meta;
    if (m.cracked && m.cracked[m.planet] && !m.won) { acts.push({ type: 'launch' }); return acts; }
    let sim;
    try { sim = game.constructor.fromJSON(game.toJSON()); } catch { sim = null; }
    const g = sim || game;
    // Core Tech perks: buy the cheapest affordable one, repeatedly.
    for (let guard = 0; guard < 40 && sim; guard++) {
      const opts = PERKS.filter((p) => g.canBuyPerk(p.id)).sort((a, b) => g.perkCost(a.id) - g.perkCost(b.id));
      if (!opts.length) break;
      g.buyPerk(opts[0].id);
      acts.push({ type: 'perk', id: opts[0].id });
    }
    for (let guard = 0; guard < 200; guard++) {
      const pick = this.bestUpgrade(g);
      if (!pick || !g.canBuy(pick)) break;
      if (!sim) { acts.push({ type: 'buy', id: pick }); break; }
      if (!g.buy(pick)) break;
      acts.push({ type: 'buy', id: pick });
    }
    acts.push({ type: 'dive' });
    return acts;
  }

  // The most wanted upgrade among the unlocked ones (affordable or not: the bot saves for it).
  bestUpgrade(g) {
    const st = g.stats();
    const m = g.meta;
    const planet = m.planet || 0;
    let best = null; let bestScore = -Infinity;
    for (const u of UPGRADES) {
      if (!g.isUnlocked(u.id)) continue;
      const cost = g.upgradeCost(u.id);
      if (!Number.isFinite(cost)) continue;
      const lvl = g.upgradeLevel(u.id);
      let w = STAT_WEIGHT[u.stat] ?? 1;
      if (u.stat === 'drillTier') w = this.needTier > (st.drillTier || 1) ? 1000 : (planet >= 1 ? 3 : 1);
      if (u.stat === 'heatShield' && planet < 3) w *= 0.3;
      if (u.stat === 'gasFilter' && planet < 1) w *= 0.6;
      if ((u.stat === 'drones' || u.stat === 'droneRate') && (m.totalDives || m.dives || 0) < 4) w *= 0.3;
      if (u.stat === 'coreDmg' && !(m.bestDepth && m.bestDepth[planet] >= 0.85 * this.planetDepthM(g))) w *= 0.4;
      // Unlocking parents counts: a node that unlocks other nodes is worth a little more at level 0.
      if (lvl === 0 && UPGRADES.some((x) => x.requires && x.requires.includes(u.id))) w *= 1.4;
      // Diminishing returns on deep levels keeps the build balanced.
      const score = (w / Math.pow(cost, 0.9)) / (1 + 0.08 * lvl);
      if (score > bestScore) { bestScore = score; best = u.id; }
    }
    return best;
  }

  planetDepthM(g) {
    const d = g.dive;
    const rows = d ? d.rows - WORLD.surfaceRows - (WORLD.coreRows || 6) : 120;
    return rows * (WORLD.metresPerRow || 2);
  }

  // ---------------------------------------------------------------- dive
  decide(game, dt) {
    if (!this.playing || game.phase !== 'dive' || !game.dive || game.dive.over) return null;
    const d = game.dive;
    if (this.diveRef !== d) { this.resetDive(); this.diveRef = d; }
    // The dive keeps its own copy of the stats (logic: dive.stats); computing them every tick is slow.
    if (!this.st || this.stDive !== d) { this.st = d.stats || game.stats(); this.stDive = d; }
    const st = this.st;
    const cols = d.cols;
    const p = d.pod;
    const here = p.y * cols + p.x;
    this.bombCool = Math.max(0, this.bombCool - dt);

    // Surfacing: cargo full and nothing worth more than the cargo is near, or about to wreck.
    const cargoVal = this.cargoValue(d, st);
    if (d.hull <= Math.max(8, d.hullMax * 0.22) && cargoVal > 0) return { type: 'surface' };
    // Running dry drops fuelLoss of the cargo (cheapest first); surfacing keeps it all. Stay while the
    // seconds left are worth more than that loss, i.e. go home just before the tank (and reserve) is empty.
    const burn = ((st.fuelDrain || 1) + (p.drilling ? (st.drillFuel || 0) : 0));
    const secsLeft = (d.fuel + (d.reserve || 0)) / Math.max(0.05, burn);
    const loss = this.expectedFuelLoss(d, st);
    if (loss > 0 && secsLeft < 0.6 + Math.min(1.5, loss / 40)) return { type: 'surface' };

    // A critter next to the pod bites every second: drill into it first (it pays a bounty too).
    for (const c of d.critters || []) {
      const dx = c.x - p.x; const dy = c.y - p.y;
      if (Math.abs(dx) + Math.abs(dy) !== 1) continue;
      return this.hold(dx < 0 ? 'left' : dx > 0 ? 'right' : dy > 0 ? 'down' : 'up');
    }
    // The core beats: back off one cell when it warns (a person reacts in ~0.35 s), wait out the pulse
    // hovering, and drill (or bomb) hard while its seams are open.
    const beat = d.coreBeat;
    if (beat && beat.phase === 'warn' && beat.t >= 0.35) {
      if (game.touchingCore()) {
        const up = here - cols;
        if (p.y > 0 && KIND[d.grid[up]] === 'empty') return this.hold('up');
        for (const [dir, dx] of [['left', -1], ['right', 1]]) {
          const c = here + dx;
          if (p.x + dx >= 0 && p.x + dx < cols && KIND[d.grid[c]] === 'empty' && KIND[d.grid[c + cols]] !== 'empty') return this.hold(dir);
        }
      } else if (p.y >= d.coreTop - 3) return this.hold(null);
    }
    if (beat && beat.phase === 'open' && d.bombs > 0 && this.bombCool <= 0 && game.touchingCore() && p.y < d.coreTop) {
      this.bombCool = 1.2; this.path = null; return { type: 'bomb' };
    }
    if (here !== this.lastCell) {
      this.lastCell = here; this.moves++; this.stuck = 0;
      // Follow the planned path: drop the steps already taken.
      if (this.path && this.path.length > 1 && this.path[1] === here) { this.path.shift(); this.pathAt = here; this.sincePlan++; }
    } else this.stuck += dt;
    const onPath = this.path && this.path[0] === here;
    const targetGone = this.path && this.path.length > 1 && KIND[d.grid[this.path[this.path.length - 1]]] === 'empty' && this.goalSolid;
    const needPlan = !onPath || this.sincePlan >= REPLAN_MOVES || targetGone || this.stuck > 4 || d.cargoCount !== this.planCargo;
    if (needPlan) {
      this.plan(game, d, st);
      this.stuck = 0;
    }
    if (this.wantSurface) return { type: 'surface' };
    if (!this.path || this.path.length < 2) {
      // Nothing reachable: bomb out if we can, otherwise ride the fuel out.
      if (d.bombs > 0 && this.bombCool <= 0) { this.bombCool = 1; this.path = null; return { type: 'bomb' }; }
      return this.hold(null);
    }
    const next = this.path[1];
    const nx = next % cols; const ny = (next / cols) | 0;
    // Bomb when the next cell is slow (bedrock above our tier or very hard rock).
    const k = KIND[d.grid[next]];
    if (d.bombs > 0 && this.bombCool <= 0) {
      const t = this.drillTime(d.grid[next], st);
      if ((k === 'bedrock' && !this.canDrill(d.grid[next], st)) || (t > 2.5 && k !== 'core')) {
        this.bombCool = 1.2; this.path = null;
        return { type: 'bomb' };
      }
    }
    let dir = null;
    if (ny > p.y) dir = 'down'; else if (ny < p.y) dir = 'up'; else if (nx < p.x) dir = 'left'; else if (nx > p.x) dir = 'right';
    return this.hold(dir);
  }

  hold(dir) {
    if (dir === this.lastDir) return { type: 'input', dir };
    this.lastDir = dir;
    return { type: 'input', dir };
  }

  cargoValue(d, st) {
    let v = 0;
    for (const id in d.cargo) v += (TILES[id] ? TILES[id].value || 0 : 0) * d.cargo[id] * (st.oreMult || 1);
    return v;
  }

  // Credits lost if the tank runs dry now: fuelLoss of the pieces, rounded up, the cheapest first.
  expectedFuelLoss(d, st) {
    let n = Math.ceil(d.cargoCount * (st.fuelLoss ?? 0) - 1e-9);
    if (n <= 0) return 0;
    const ids = Object.keys(d.cargo).sort((a, b) => (TILES[a].value || 0) - (TILES[b].value || 0));
    let v = 0;
    for (const id of ids) { const k = Math.min(n, d.cargo[id]); v += k * (TILES[id].value || 0) * (st.oreMult || 1); n -= k; if (n <= 0) break; }
    return v;
  }

  canDrill(tid, st) {
    const t = TILES[TILE_IDS[tid]];
    if (!t) return false;
    if (t.kind === 'lava') return false;
    if (t.kind === 'bedrock' || t.tier) return (st.drillTier || 1) >= (t.tier || 2);
    return Number.isFinite(t.hard);
  }

  drillTime(tid, st) { return HARD[tid] / Math.max(0.05, st.drillPower || 1); }

  // Windowed Dijkstra from the pod. Picks a target and stores the path.
  plan(game, d, st) {
    const cols = d.cols; const rows = d.rows;
    const p = d.pod;
    const y0 = Math.max(0, p.y - UPWIN); const y1 = Math.min(rows - 1, p.y + WINDOW);
    const n = (y1 - y0 + 1) * cols;
    if (!this.dist || this.dist.length < n) {
      this.dist = new Float64Array(n); this.prev = new Int32Array(n); this.heap = new Heap(n);
    }
    const dist = this.dist; const prev = this.prev; const heap = this.heap;
    dist.fill(Infinity, 0, n); prev.fill(-1, 0, n); heap.clear();
    const grid = d.grid; const seen = d.seen;
    const moveT = st.moveTime || 0.14;
    const power = Math.max(0.05, st.drillPower || 1);
    const tier = st.drillTier || 1;
    const hullFrac = d.hull / Math.max(1, d.hullMax);
    const gasDmg = (TILES.gas ? TILES.gas.dmg || 20 : 20) * (1 - (st.gasFilter || 0));
    const heatPen = (1 - Math.min(1, st.heatShield || 0)) * 3;
    const fuelFrac = d.fuel / Math.max(1, d.fuelMax);
    const bombs = d.bombs || 0;
    const L = (x, y) => (y - y0) * cols + x;
    const isLavaSeen = (x, y) => y >= 0 && y < rows && x >= 0 && x < cols && KIND[grid[y * cols + x]] === 'lava' && (seen[y * cols + x] || KIND[grid[y * cols + x]] === 'lava');
    // Cost to enter cell (x,y). Unseen ores/hazards look like dirt (fog of war).
    const enter = (x, y, up) => {
      const i = y * cols + x; const tid = grid[i]; let k = KIND[tid];
      const vis = seen[i];
      const pw = up ? power / UP_DRILL : power;
      let c;
      if (k === 'empty') c = moveT;
      else if (k === 'lava') return Infinity;
      else if (k === 'core') return Infinity;
      else if (y >= rows - 1) return Infinity;
      else if (!vis && (k === 'ore' || k === 'gas' || k === 'fuel' || k === 'crate' || k === 'fossil' || k === 'artifact')) c = 0.7 / pw + moveT;
      else if (k === 'bedrock' || TILES[TILE_IDS[tid]].tier) {
        if (tier >= (TILES[TILE_IDS[tid]].tier || 2)) c = HARD[tid] / pw + moveT;
        else if (!up && bombs > 0 && tier + 1 + (st.bombTier || 0) >= (TILES[TILE_IDS[tid]].tier || 2)) c = 3 + moveT;
        else return Infinity;
      } else {
        c = HARD[tid] / pw + moveT;
        if (!Number.isFinite(c)) return Infinity;
      }
      if (vis && k === 'gas') {
        if (d.hull - gasDmg <= d.hullMax * 0.25) return Infinity;
        c += gasDmg * 0.4 + (hullFrac < 0.6 ? 8 : 0);
      }
      if (heatPen > 0 && (isLavaSeen(x - 1, y) || isLavaSeen(x + 1, y) || isLavaSeen(x, y + 1) || isLavaSeen(x, y - 1))) c += heatPen;
      return c;
    };
    const s = L(p.x, p.y);
    dist[s] = 0; heap.push(0, s);
    // Items worth heading for, evaluated as they settle.
    let bestScore = 0; let bestNode = -1; let coreNode = -1; let coreCost = Infinity;
    let deepNode = s; let deepY = p.y; let deepCost = 0;
    let blockedTier = 0;
    const st2 = this.cargoFull = d.cargoCount >= d.cargoMax;
    const oreMult = st.oreMult || 1;
    const fuelLeft = d.fuel;
    const fuelRate = (st.fuelDrain || 1) + (st.drillFuel || 0) * 0.7;
    while (heap.n) {
      const kk = heap.topKey(); const u = heap.pop();
      if (kk > dist[u]) continue;
      const ux = u % cols; const uy = ((u / cols) | 0) + y0;
      if (kk * fuelRate > fuelLeft + 2) continue; // out of fuel range
      // evaluate the cell as a target
      if (u !== s) {
        const gi = uy * cols + ux; const k = KIND[grid[gi]];
        if (uy > deepY || (uy === deepY && kk < deepCost)) { deepY = uy; deepNode = u; deepCost = kk; }
        // the cell itself held something only if it is still solid; targets are the solid cells we enter
        if (seen[gi]) {
          let v = 0;
          const tid = TILE_IDS[grid[gi]]; const t = TILES[tid];
          if (k === 'ore' && !st2) v = (t.value || 1) * oreMult;
          else if (k === 'fuel') v = fuelFrac < 0.6 ? (t.fuel || 20) * (st.fuelCellBonus || 1) * (1 - fuelFrac) * 1.2 : 0;
          else if (k === 'crate') v = 30 * (st.crateBonus || 1);
          else if (k === 'fossil') v = 40;
          else if (k === 'artifact') v = 120;
          if (v > 0) {
            const sc = v / (kk + 1.2);
            if (sc > bestScore) { bestScore = sc; bestNode = u; }
          }
        }
      }
      for (let j = 0; j < 4; j++) {
        const nx = ux + DIRS[j][1]; const ny = uy + DIRS[j][2];
        if (nx < 0 || nx >= cols || ny > y1 || ny < y0 || (j === 3 && ny < WORLD.surfaceRows)) continue;
        const gi = ny * cols + nx;
        const k = KIND[grid[gi]];
        if (k === 'core') {
          if (kk + 0.01 < coreCost) { coreCost = kk; coreNode = -2 - (L(nx, ny)); prev[L(nx, ny)] = u; }
          continue;
        }
        if (k === 'bedrock' && tier < (TILES[TILE_IDS[grid[gi]]].tier || 2)) blockedTier = Math.max(blockedTier, TILES[TILE_IDS[grid[gi]]].tier || 2);
        const c = enter(nx, ny, j === 3);
        if (!Number.isFinite(c)) continue;
        const v = L(nx, ny);
        const nd = kk + c;
        if (nd < dist[v]) { dist[v] = nd; prev[v] = u; heap.push(nd, v); }
      }
    }
    // Remember a bedrock wall we cannot pass (the shop saves for the tier).
    if (blockedTier && deepY < y1 && deepY < rows - 1 && coreNode === -1) this.needTier = Math.max(this.needTier, blockedTier);
    // Choose: the core beats everything; otherwise best item vs going deeper.
    let goal = -1;
    this.wantSurface = false;
    if (coreNode !== -1) {
      goal = -2 - coreNode;
    } else {
      // Going deeper is worth roughly the value of a typical ore per few rows.
      const rowsDown = deepY - p.y;
      const deepScore = rowsDown > 0 ? (rowsDown * 0.9 * this.bandValue(d, p.y)) / (deepCost + 1.2) : 0;
      if (this.cargoFull) {
        // Full: only crates/fossils/artifacts/fuel matter now. Ride on only for something good or the core.
        const fuelSecs = d.fuel / Math.max(0.1, st.fuelDrain || 1);
        if (bestNode >= 0 && bestScore > 4) goal = bestNode;
        else if (fuelSecs > 25 && this.coreLikely(d, p.y, fuelSecs, st)) goal = deepNode;
        else { this.wantSurface = true; return; }
      } else if (bestNode >= 0 && bestScore >= deepScore * 0.8) goal = bestNode;
      else goal = deepNode;
    }
    this.sincePlan = 0; this.planCargo = d.cargoCount;
    if (goal < 0 || goal === s) { this.path = null; this.pathAt = p.y * cols + p.x; return; }
    const path = [];
    for (let v = goal; v !== -1; v = prev[v]) { path.push(((v / cols) | 0) * cols + y0 * cols + (v % cols)); if (v === s) break; }
    path.reverse();
    this.path = path;
    this.pathAt = p.y * cols + p.x;
    this.sincePlan = 0;
    this.planCargo = d.cargoCount;
    this.goalSolid = KIND[grid[path[path.length - 1]]] !== 'empty';
  }

  // Rough value per ore cell in the band at row y.
  bandValue(d, y) {
    return 3 + Math.max(0, y - WORLD.surfaceRows) * 0.08;
  }

  // Is the core within a dive's reach from here? (rows left vs fuel left at ~1 row per drill time)
  coreLikely(d, y, fuelSecs, st) {
    const coreTop = d.rows - (WORLD.coreRows || 6);
    const rowsLeft = coreTop - y;
    return rowsLeft < fuelSecs * Math.max(0.5, st.drillPower || 1) * 0.9;
  }
}
