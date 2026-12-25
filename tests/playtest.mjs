// Automated playtest. Run: node tests/playtest.mjs [seeds]
// Rule checks on the pure logic, then the bot plays whole campaigns and prints a balance table.
// Exit code 0 = pass, 1 = fail. Update the bot when the mechanic changes;
// never delete checks to make it pass.
import * as D from '../game/js/data.js';
import { Game } from '../game/js/logic.js';
import { Bot } from '../game/js/bot.js';
import { SaveStore, encodeSave, decodeSave } from '../game/js/save.js';
import os from 'node:os';
import { readFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const { WORLD, TILES, TILE_IDS, PLANETS, UPGRADES, PERKS, ARTIFACTS, FOSSILS, CRITTERS, FACING, BASE_STATS, mustFlip, turnAngle } = D;
const STEP = WORLD.step || 1 / 60;
const failures = [];
function check(ok, what) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
}
// Runs a group of checks; an exception (missing API, crash) is a failure, not a crash of the playtest.
function group(name, fn) {
  try { fn(); } catch (e) { check(false, `${name}: threw ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`); }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const T = (id) => TILE_IDS.indexOf(id);
const firstOf = (kind) => TILE_IDS.find((id) => TILES[id].kind === kind);

// ------------------------------------------------------------------ lab helpers
// A fresh game, in a dive, with a clean column of `fill` around the pod and no critters.
function lab({ seed = 7, fill, credits = 0, buys = [] } = {}) {
  const g = new Game({ seed });
  g.meta.credits = credits;
  for (const id of buys) buyWithParents(g, id);
  g.startDive();
  const d = g.dive;
  d.critters = [];
  const dirt = fill || PLANETS[g.meta.planet].bands[0].dirt;
  // park the pod a few rows underground so every neighbour (up included) is solid
  const x = d.pod.x; const y = WORLD.surfaceRows + 6;
  Object.assign(d.pod, { x, y, fx: x, fy: y, drilling: null, falling: false });
  if ('move' in d.pod) d.pod.move = null;
  // put the pod in a cleared cell with a solid floor of `dirt` below everything
  for (let yy = Math.max(WORLD.surfaceRows, y - 2); yy < Math.min(d.rows - 1, y + 14); yy++) {
    for (let xx = 0; xx < d.cols; xx++) { d.grid[yy * d.cols + xx] = T(dirt); d.seen[yy * d.cols + xx] = 1; }
  }
  d.grid[y * d.cols + x] = 0;
  return g;
}
function setCell(d, x, y, id) { d.grid[y * d.cols + x] = id === 'empty' ? 0 : T(id); d.seen[y * d.cols + x] = 1; }
function stepFor(g, secs, until) {
  let t = 0;
  while (t < secs && g.phase === 'dive') { g.step(STEP); t += STEP; if (until && until(g)) break; }
  return t;
}
// Holds `dir` until the pod leaves its cell; returns the seconds taken (Infinity if it never moves).
function timeToEnter(g, dir, max = 30) {
  const d = g.dive; const x0 = d.pod.x; const y0 = d.pod.y;
  g.setInput(dir);
  const t = stepFor(g, max, () => !g.dive || g.dive.pod.x !== x0 || g.dive.pod.y !== y0);
  g.setInput(null);
  return g.dive && (g.dive.pod.x !== x0 || g.dive.pod.y !== y0) ? t : Infinity;
}
function buyWithParents(g, id, depth = 0) {
  const u = UPGRADES.find((x) => x.id === id);
  if (!u || depth > 10) return false;
  for (const r of u.requires || []) if (g.upgradeLevel(r) < 1) buyWithParents(g, r, depth + 1);
  // nodes gated to a later planet (unlockPlanet): pretend we got there for the purchase
  const planet = g.meta.planet;
  if (u.unlockPlanet != null && planet < u.unlockPlanet) g.meta.planet = u.unlockPlanet;
  g.meta.credits += g.upgradeCost(id);
  const ok = g.buy(id);
  g.meta.planet = planet;
  return ok;
}
const upgradeFor = (stat) => UPGRADES.find((u) => u.stat === stat);
const collectEvents = (g, secs, dir) => {
  const out = []; let t = 0;
  if (dir !== undefined) g.setInput(dir);
  while (t < secs && g.phase === 'dive') { g.step(STEP); t += STEP; out.push(...g.events); }
  return out;
};

// ------------------------------------------------------------------ rule checks
function checkData() {
  check(PLANETS.length === 4, `4 planets (got ${PLANETS.length})`);
  check(UPGRADES.length >= 28, `about 32 upgrade nodes (got ${UPGRADES.length})`);
  check(new Set(UPGRADES.map((u) => u.branch)).size === 8 && D.BRANCHES.length === 8, 'upgrades span 8 branches');
  check(PERKS.length === 8, `8 Core Tech perks (got ${PERKS.length})`);
  check(ARTIFACTS.length === 16, `16 artifacts (got ${ARTIFACTS.length})`);
  check(FOSSILS.length === 12, `12 fossils (got ${FOSSILS.length})`);
  const missing = [];
  const need = (ok, what) => { if (!ok) missing.push(what); };
  const artIds = new Set(ARTIFACTS.map((a) => a.id)); const fosIds = new Set(FOSSILS.map((f) => f.id));
  const upIds = new Set(UPGRADES.map((u) => u.id));
  for (const p of PLANETS) {
    need(p.bands && p.bands.length === 4, `${p.id} has 4 bands`);
    for (const b of p.bands || []) {
      need(TILES[b.dirt] && TILES[b.dirt].kind === 'dirt', `${p.id}/${b.name} dirt ${b.dirt}`);
      for (const [o] of b.ores || []) need(TILES[o] && TILES[o].kind === 'ore', `${p.id}/${b.name} ore ${o}`);
      for (const c of b.critters || []) need(CRITTERS[Array.isArray(c) ? c[0] : c], `${p.id}/${b.name} critter ${c}`);
      for (const f of b.fossils || []) need(fosIds.has(f), `${p.id}/${b.name} fossil ${f}`);
    }
    for (const a of p.artifacts || []) need(artIds.has(a), `${p.id} artifact ${a}`);
    need(p.core && p.core.hp > 0, `${p.id} core hp`);
  }
  for (const u of UPGRADES) {
    for (const r of u.requires || []) need(upIds.has(r), `${u.id} requires ${r}`);
    need(u.stat in BASE_STATS, `${u.id} stat ${u.stat} in BASE_STATS`);
    need(D.BRANCHES.some((b) => b.id === u.branch), `${u.id} branch ${u.branch}`);
  }
  for (const k of [...PERKS, ...ARTIFACTS]) if (k.stat) need(k.stat in BASE_STATS, `${k.id} stat ${k.stat} in BASE_STATS`);
  for (const id of D.ORES || []) need(TILES[id] && TILES[id].value > 0, `ORES ${id} has a value`);
  check(missing.length === 0, `every id referenced in data exists${missing.length ? ` (missing: ${missing.slice(0, 12).join('; ')})` : ''}`);
  const statsUsed = new Set(UPGRADES.map((u) => u.stat));
  for (const s of ['drillPower', 'drillTier', 'fuelMax', 'cargoMax', 'hullMax', 'radar', 'gasFilter', 'heatShield', 'drones'])
    check(statsUsed.has(s), `an upgrade raises ${s}`);
}

function checkFacing() {
  // Every creature icon and the pod declare which way they point (left/right/up/down/front).
  const OK = ['left', 'right', 'up', 'down', 'front'];
  const icons = Object.values(CRITTERS).map((c) => c.icon);
  const podIcon = (D.POD && D.POD.icon) || 'drill';
  // The pod is rotated with turnAngle, so a diagonal (down-right etc.) is a valid declaration for it.
  const DIAG = ['down-right', 'down-left', 'up-right', 'up-left'];
  const missing = icons.filter((ic) => !OK.includes(FACING[ic]));
  if (![...OK, ...DIAG].includes(FACING[podIcon])) missing.push(podIcon);
  if (D.POD && D.POD.facing && D.POD.facing !== FACING[podIcon]) missing.push(`POD.facing ${D.POD.facing} != FACING.${podIcon} ${FACING[podIcon]}`);
  check(Object.keys(CRITTERS).length > 0, 'critters are defined');
  check(missing.length === 0, `every critter and the pod declare FACING${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`);
  check(mustFlip('left', 'right') && mustFlip('right', 'left') && !mustFlip('right', 'right') && !mustFlip('front', 'left') && !mustFlip('down', 'left'),
    'mustFlip mirrors only left/right icons that look the wrong way');
  check(near(turnAngle('down', 'down'), 0, 1e-9) && near(turnAngle('right', 'down'), Math.PI / 2, 1e-9)
    && near(Math.cos(turnAngle('down', 'up')), -1, 1e-9) && near(Math.cos(turnAngle('left', 'right')), -1, 1e-9),
    'turnAngle rotates icons to point the right way');
}

function checkDrill() {
  const dirt = PLANETS[0].bands[0].dirt;
  const g = lab({ fill: dirt });
  const tDirt = timeToEnter(g, 'down');
  const g2 = lab({ fill: 'rock' });
  const tRock = timeToEnter(g2, 'down');
  const ratio = tRock / tDirt;
  const expect = (TILES.rock.hard / 1 + BASE_STATS.moveTime) / (TILES[dirt].hard / 1 + BASE_STATS.moveTime);
  console.log(`     drill: ${dirt} ${tDirt.toFixed(2)} s, rock ${tRock.toFixed(2)} s`);
  check(Number.isFinite(tDirt) && tRock > tDirt * 1.5, `harder cells take longer to drill (${tDirt.toFixed(2)} vs ${tRock.toFixed(2)} s)`);
  check(ratio > expect * 0.6 && ratio < expect * 1.6, `drill time follows hardness (ratio ${ratio.toFixed(2)}, expected about ${expect.toFixed(2)})`);
  const pw = upgradeFor('drillPower');
  const g3 = lab({ fill: 'rock', buys: [pw.id, pw.id, pw.id, pw.id] });
  const p3 = g3.stats().drillPower;
  const tFast = timeToEnter(g3, 'down');
  check(p3 > BASE_STATS.drillPower && tFast < tRock * 0.85, `more drill power drills faster (power ${p3.toFixed(2)}: ${tFast.toFixed(2)} s vs ${tRock.toFixed(2)} s)`);
  // sideways too
  const g4 = lab({ fill: dirt });
  check(Number.isFinite(timeToEnter(g4, 'right')), 'the pod drills sideways');
  // up: drills into solid cells at WORLD.upDrill x the drill time (players press up under ore), moves through open ones
  const g5 = lab({ fill: 'rock' });
  const d5 = g5.dive;
  const tUp = timeToEnter(g5, 'up', 30);
  const upX = WORLD.upDrill || 1.5;
  const expUp = TILES.rock.hard * upX + BASE_STATS.moveTime * 0;
  check(Number.isFinite(tUp) && near(tUp, expUp, 0.15) && tUp > tRock * 1.3, `the pod drills up into solid rock, ${upX}x slower (${tUp.toFixed(2)} s up vs ${tRock.toFixed(2)} s down, expected about ${expUp.toFixed(2)} s)`);
  const g5b = lab({ fill: dirt });
  const d5b = g5b.dive;
  const oreUp = D.ORES[0];
  setCell(d5b, d5b.pod.x, d5b.pod.y - 1, oreUp);
  setCell(d5b, d5b.pod.x, d5b.pod.y + 1, 'empty'); // even over a hole the pod clings while drilling up
  const yb = d5b.pod.y;
  g5b.setInput('up'); stepFor(g5b, 3, () => g5b.dive.cargoCount > 0); g5b.setInput(null);
  check(g5b.dive.cargoCount === 1 && g5b.dive.pod.y <= yb, `drilling up into ore over a hole collects it (cargo ${g5b.dive.cargoCount}, row ${g5b.dive.pod.y} from ${yb})`);
  setCell(d5, d5.pod.x, d5.pod.y - 1, 'empty');
  check(Number.isFinite(timeToEnter(g5, 'up', 3)), 'the pod moves up into an open cell');
  // gravity
  const g6 = lab({ fill: dirt });
  const d6 = g6.dive; const y6 = d6.pod.y;
  for (let k = 1; k <= 3; k++) setCell(d6, d6.pod.x, y6 + k, 'empty');
  stepFor(g6, 2);
  check(g6.dive.pod.y === y6 + 3, `the pod falls through open cells (fell ${g6.dive.pod.y - y6} of 3)`);
  {
    // after flying up the pod hovers where it stopped; Down drops it again
    const gh = lab({ fill: dirt });
    const dh = gh.dive; const yh = dh.pod.y;
    for (let k = -3; k <= 0; k++) setCell(dh, dh.pod.x, yh + k, 'empty');
    for (let k = 1; k <= 3; k++) setCell(dh, dh.pod.x, yh + k, 'empty');
    gh.setInput('up'); stepFor(gh, 3, () => gh.dive.pod.y <= yh - 2); gh.setInput(null);
    const yUp = gh.dive.pod.y; stepFor(gh, 1.5);
    check(yUp <= yh - 2 && gh.dive.pod.y === yUp, `after flying up and letting go the pod hovers (row ${gh.dive.pod.y}, stopped at ${yUp})`);
    gh.setInput('down'); stepFor(gh, 0.4); gh.setInput(null); stepFor(gh, 2);
    check(gh.dive.pod.y === yh + 3, `pressing Down drops a hovering pod to the floor (row ${gh.dive.pod.y} of ${yh + 3})`);
  }
  // the pod cannot leave the grid
  const g7 = lab({ fill: dirt });
  const d7 = g7.dive; d7.grid.fill(0, d7.pod.y * d7.cols, d7.pod.y * d7.cols + d7.cols);
  g7.setInput('left'); stepFor(g7, 6); g7.setInput(null);
  check(g7.dive.pod.x === 0, 'the pod stops at the left edge');
}

function checkFuel() {
  const g = lab();
  const d = g.dive; const f0 = d.fuel;
  check(near(d.fuel, d.fuelMax, 1e-6) && near(d.fuelMax, g.stats().fuelMax, 1e-6), 'a dive starts with a full tank');
  stepFor(g, 2);
  const drained = f0 - g.dive.fuel;
  check(near(drained, 2 * g.stats().fuelDrain, 0.15), `fuel drains ${g.stats().fuelDrain}/s while idle (drained ${drained.toFixed(2)} in 2 s)`);
  const g2 = lab({ fill: 'rock' });
  const fa = g2.dive.fuel; g2.setInput('down'); stepFor(g2, 0.9); const used = fa - g2.dive.fuel;
  check(used > 0.9 * g2.stats().fuelDrain + 0.5 * 0.9 * g2.stats().drillFuel, `drilling burns extra fuel (${used.toFixed(2)} in 0.9 s)`);
  // fuel out ends the dive: the emergency winch drops fuelLoss (30%) of the cargo, rounded up, the cheapest first
  const g3 = lab();
  const ore = D.ORES[0]; const rich = D.ORES[3];
  g3.dive.cargo = { [ore]: 7, [rich]: 3 }; g3.dive.cargoCount = 10;
  g3.dive.fuel = 0.05;
  const ev = collectEvents(g3, 1);
  const h3 = g3.lastHaul;
  check(g3.phase === 'base' && h3 && h3.reason === 'fuel', `fuel out ends the dive with reason fuel (${h3 && h3.reason})`);
  check(BASE_STATS.fuelLoss === 0.3 && h3 && h3.lost && h3.lost[ore] === 3 && !h3.lost[rich] && h3.ore[ore].count === 4 && h3.ore[rich].count === 3 && h3.lostReason === 'fuel',
    `fuel out loses 30% of the cargo, the cheapest first (lost ${JSON.stringify(h3 && h3.lost)}, kept ${h3 && h3.ore[ore] && h3.ore[ore].count} ${ore} + ${h3 && h3.ore[rich] && h3.ore[rich].count} ${rich})`);
  check(ev.some((e) => e.type === 'dive-end'), 'a dive-end event fires');
  const value = (TILES[ore].value * 4 + TILES[rich].value * 3) * g3.stats().oreMult;
  check(g3.lastHaul && g3.meta.credits >= value && g3.lastHaul.total >= value, `the haul is sold (${g3.meta.credits} credits)`);
  // fuel cell refuels
  const g4 = lab();
  const d4 = g4.dive; d4.fuel = 20;
  setCell(d4, d4.pod.x, d4.pod.y + 1, 'fuel');
  const f4 = d4.fuel; const t4 = timeToEnter(g4, 'down');
  check(g4.dive.fuel > f4 - t4 * 2 + TILES.fuel.fuel * 0.5, `a fuel cell refuels (${f4.toFixed(1)} -> ${g4.dive.fuel.toFixed(1)})`);
  // surface keeps everything
  const g5 = lab();
  g5.dive.cargo = { [ore]: 2 }; g5.dive.cargoCount = 2;
  g5.surface();
  check(g5.phase === 'base' && g5.lastHaul.reason === 'surface' && g5.lastHaul.ore[ore].count === 2, 'surfacing ends the dive and keeps the haul');
  check(g5.lastHaul.lostCount === 0 && Object.keys(g5.lastHaul.lost).length === 0, 'surfacing loses nothing');
  // a single piece still costs one (rounded up); the Reserve Winch cuts the loss
  const one = lab(); one.dive.cargo = { [ore]: 1 }; one.dive.cargoCount = 1; one.dive.fuel = 0.01; stepFor(one, 0.5);
  check(one.lastHaul.lost[ore] === 1, 'a dry tank with one piece loses it (rounded up)');
  const wu = upgradeFor('fuelLoss');
  check(!!wu && (wu.branch === 'fuel' || wu.branch === 'cargo'), `an upgrade in the Fuel or Cargo branch cuts the dry-tank loss (${wu && wu.id})`);
  if (wu) {
    const gw = lab({ buys: [wu.id] });
    gw.dive.cargo = { [ore]: 10 }; gw.dive.cargoCount = 10; gw.dive.fuel = 0.01; stepFor(gw, 0.5);
    const lw = gw.lastHaul.lost[ore] || 0;
    check(lw === Math.ceil(10 * gw.stats().fuelLoss - 1e-9) && lw < 3, `${wu.name} cuts the dry-tank loss (${lw} of 10 lost)`);
  }
  // the reserve tank refills before the winch
  const rt = upgradeFor('reserveFuel');
  if (rt) {
    const gr = lab({ buys: [rt.id] }); gr.dive.cargo = { [ore]: 5 }; gr.dive.cargoCount = 5; gr.dive.fuel = 0.01;
    stepFor(gr, 0.5);
    check(gr.phase === 'dive' && gr.dive.fuel > 1, 'the Reserve Tank refills once instead of ending the dive');
  }
}

function checkHull() {
  const ore = D.ORES[0];
  const g = lab();
  const d = g.dive;
  d.cargo = { [ore]: 5 }; d.cargoCount = 5;
  d.hull = 1;
  setCell(d, d.pod.x, d.pod.y + 1, 'gas');
  g.setInput('down'); stepFor(g, 4);
  const h = g.lastHaul;
  check(g.phase === 'base' && h && h.reason === 'wreck', `hull 0 wrecks the pod (${h && h.reason})`);
  const kept = h && h.ore[ore] ? h.ore[ore].count : 0;
  check(kept === 2 && h.lost && h.lost[ore] === 3, `a wreck loses half the cargo, rounded up (kept ${kept} of 5)`);
  check(g.meta.stats && g.meta.stats.wrecks === 1, 'wrecks are counted');
  // gas damage and filter
  const gasHit = (buys) => {
    const g2 = lab({ buys });
    const d2 = g2.dive; const h0 = d2.hull;
    setCell(d2, d2.pod.x, d2.pod.y + 1, 'gas');
    const ev = collectEvents(g2, 2.5, 'down');
    return { dmg: h0 - g2.dive.hull, ev };
  };
  const raw = gasHit([]);
  check(near(raw.dmg, TILES.gas.dmg, TILES.gas.dmg * 0.25) && raw.ev.some((e) => e.type === 'gas'), `a gas pocket damages the hull (${raw.dmg.toFixed(1)}, dmg ${TILES.gas.dmg})`);
  const gf = upgradeFor('gasFilter');
  if (gf) {
    const filtered = gasHit([gf.id, gf.id]);
    check(filtered.dmg < raw.dmg * 0.9, `the gas filter reduces gas damage (${filtered.dmg.toFixed(1)} vs ${raw.dmg.toFixed(1)})`);
  } else check(false, 'a gas filter upgrade exists');
  // lava: not drillable, burns when adjacent
  const g3 = lab();
  const d3 = g3.dive;
  setCell(d3, d3.pod.x, d3.pod.y + 1, 'lava');
  check(!Number.isFinite(timeToEnter(g3, 'down', 3)), 'lava is not drillable');
  const g4 = lab();
  const d4 = g4.dive; const h4 = d4.hull;
  setCell(d4, d4.pod.x + 1, d4.pod.y, 'lava');
  const ev4 = collectEvents(g4, 2);
  check(h4 - g4.dive.hull > 1 && ev4.some((e) => e.type === 'heat'), `lava burns the pod next to it (${(h4 - g4.dive.hull).toFixed(1)} in 2 s)`);
  const hs = upgradeFor('heatShield');
  if (hs) {
    const g5 = lab({ buys: [hs.id, hs.id, hs.id] });
    const d5 = g5.dive; const h5 = d5.hull;
    setCell(d5, d5.pod.x + 1, d5.pod.y, 'lava');
    stepFor(g5, 2);
    check(h5 - g5.dive.hull < (h4 - g4.dive.hull) * 0.9, 'the heat shield reduces lava damage');
  }
}

function checkCargoAndBedrock() {
  const ore = D.ORES[0];
  const g = lab();
  const d = g.dive;
  d.cargo = { [ore]: d.cargoMax - 1 }; d.cargoCount = d.cargoMax - 1;
  setCell(d, d.pod.x, d.pod.y + 1, ore); setCell(d, d.pod.x, d.pod.y + 2, ore);
  const ev = collectEvents(g, 6, 'down');
  check(g.dive.cargoCount === g.dive.cargoMax, `cargo stops at the cap (${g.dive.cargoCount}/${g.dive.cargoMax})`);
  check(ev.some((e) => e.type === 'cargo-full'), 'a full hold says so (cargo-full)');
  check(ev.filter((e) => e.type === 'ore').length === 1, 'only one ore was picked up into the last slot');
  // bedrock blocks below its tier
  const g2 = lab();
  const d2 = g2.dive; const y2 = d2.pod.y;
  setCell(d2, d2.pod.x, y2 + 1, 'bedrock');
  const ev2 = collectEvents(g2, 6, 'down');
  check(g2.dive.pod.y === y2 && g2.dive.grid[(y2 + 1) * d2.cols + d2.pod.x] === T('bedrock'), 'bedrock blocks a drill below its tier');
  check(ev2.some((e) => e.type === 'blocked'), 'blocked fires on bedrock');
  const tu = upgradeFor('drillTier');
  if (tu) {
    const g3 = lab({ buys: Array(Math.max(1, (TILES.bedrock.tier || 2) - 1)).fill(tu.id) });
    check(g3.stats().drillTier >= TILES.bedrock.tier, `the tier upgrade reaches tier ${TILES.bedrock.tier}`);
    const d3 = g3.dive;
    setCell(d3, d3.pod.x, d3.pod.y + 1, 'bedrock');
    check(Number.isFinite(timeToEnter(g3, 'down', 20)), 'a high enough tier drills bedrock');
  }
  // bombs clear 3x3
  const bu = upgradeFor('bombs');
  if (bu) {
    const g4 = lab({ fill: 'rock', buys: [bu.id] });
    const d4 = g4.dive;
    check(d4.bombs > 0, 'the bomb upgrade gives bombs');
    const b0 = d4.bombs;
    const px = d4.pod.x; const py = d4.pod.y; // the pod falls into the crater afterwards: count around where it blew
    const ok = g4.bomb();
    stepFor(g4, 0.5);
    let cleared = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = px + dx; const y = py + dy;
      if (x >= 0 && x < d4.cols && g4.dive.grid[y * d4.cols + x] === 0) cleared++;
    }
    check(ok && g4.dive.bombs === b0 - 1 && cleared === 9, `a bomb clears the 3x3 around the pod (${cleared} of 9 open)`);
    // GAME.md: bombs are how you get past bedrock you cannot drill yet (data.js: "Bombs clear everything except lava and core")
    const g5 = lab({ buys: [bu.id] });
    const d5 = g5.dive;
    setCell(d5, d5.pod.x, d5.pod.y + 1, 'bedrock');
    const tier5 = g5.stats().drillTier;
    g5.bomb();
    check(tier5 < TILES.bedrock.tier && g5.dive.grid[(d5.pod.y + 1) * d5.cols + d5.pod.x] !== T('bedrock'), `a bomb clears bedrock the drill cannot cut (tier ${tier5} vs ${TILES.bedrock.tier})`);
    let guard = 0; while (g5.phase === 'dive' && g5.dive.bombs > 0 && guard++ < 20) g5.bomb();
    check(g5.phase === 'dive' && g5.dive.bombs === 0 && !g5.bomb(), 'bombs run out');
  } else check(false, 'a bomb upgrade exists');
}

function findCore(d) {
  const ci = TILE_IDS.findIndex((id) => TILES[id].kind === 'core');
  for (let i = 0; i < d.grid.length; i++) if (d.grid[i] === ci) return { x: i % d.cols, y: (i / d.cols) | 0 };
  return null;
}
function parkAboveCore(g) {
  const d = g.dive; const c = findCore(d);
  d.pod.x = c.x; d.pod.y = c.y - 1; d.pod.fx = c.x; d.pod.fy = c.y - 1;
  d.grid[(c.y - 1) * d.cols + c.x] = 0;
  d.critters = [];
  for (let y = c.y - 4; y < c.y - 1; y++) d.grid[y * d.cols + c.x] = T(PLANETS[0].bands[3].dirt);
  return c;
}

function checkCore() {
  const g = new Game({ seed: 3 });
  const max = PLANETS[0].core.hp;
  check(g.meta.coreHp[0] === max, `the core starts at full HP (${g.meta.coreHp[0]}/${max})`);
  g.startDive();
  check(!!findCore(g.dive), 'the world has a core at the bottom');
  parkAboveCore(g);
  const ev = collectEvents(g, 2, 'down');
  g.surface();
  const hp1 = g.meta.coreHp[0];
  check(hp1 < max && ev.some((e) => e.type === 'core-hit'), `drilling the core damages it (${max} -> ${hp1.toFixed(1)})`);
  check(g.lastHaul && g.lastHaul.coreDamage > 0, 'the haul reports core damage');
  const coreM = PLANETS[0].depth * (D.WORLD.metresPerRow || 2);
  check(g.lastHaul.depth <= coreM && g.meta.bestDepth[0] <= coreM, `depth never reads deeper than the core (${g.lastHaul.depth} m, best ${g.meta.bestDepth[0]} m, core ${coreM} m)`);
  check(Game.fromJSON({ meta: { bestDepth: [coreM + 2] } }).meta.bestDepth[0] === coreM, 'an old save with a best depth past the core is capped');
  {
    // the pod can never get beside or below the core: try every direction from the chamber for a while
    const gp = new Game({ seed: 5 });
    gp.meta.upgrades = Object.fromEntries(D.UPGRADES.map((u) => [u.id, u.max]));
    gp.startDive();
    parkAboveCore(gp);
    const top = gp.dive.coreTop;
    let deepest = 0;
    for (const dir of ['left', 'down', 'right', 'down', 'left', 'left', 'down', 'right', 'right', 'right', 'down']) {
      for (let i = 0; i < 120 && gp.phase === 'dive'; i++) { gp.setInput(dir); gp.step(1 / 60); if (gp.dive.pod.y > deepest) deepest = gp.dive.pod.y; }
      if (gp.phase === 'dive') { gp.bomb(); gp.step(1 / 60); if (gp.dive && gp.dive.pod.y > deepest) deepest = gp.dive.pod.y; }
    }
    check(deepest < top, `the pod cannot get past the core (deepest row ${deepest}, core top row ${top})`);
  }
  {
    // the core fights back: warn, then a pulse that hurts a pod touching it, then open seams for double damage
    const B = D.CORE_BEAT;
    const gb = new Game({ seed: 7 });
    gb.startDive(); parkAboveCore(gb);
    const hull0 = gb.dive.hull;
    const evb = collectEvents(gb, B.calm + B.warn + 0.3, 'down');
    const warn = evb.find((e) => e.type === 'core-warn'), pulse = evb.find((e) => e.type === 'core-pulse');
    check(!!warn && !!pulse && pulse.hit && evb.some((e) => e.type === 'hurt' && e.source === 'core'), 'the core warns, then its pulse hurts a pod touching it');
    check(gb.phase !== 'dive' || gb.dive.hull <= hull0 - Math.round(B.hurt * gb.dive.hullMax) + 1, `the pulse takes ${Math.round(B.hurt * 100)}% of the hull (${hull0} -> ${gb.dive && gb.dive.hull})`);
    check(gb.dive && gb.dive.coreBeat && gb.dive.coreBeat.phase === 'open' && gb.coreMult() === B.mult, `after the pulse the core is open for x${B.mult} damage`);
    // drilling while open does mult x the damage of drilling while calm
    const rate = (phase) => {
      const gr = new Game({ seed: 7 }); gr.startDive(); parkAboveCore(gr);
      gr.dive.coreBeat = { phase, t: 0, k: 0 }; const h0 = gr.meta.coreHp[0];
      gr.setInput('down'); for (let i = 0; i < 30; i++) gr.step(1 / 60);
      return h0 - gr.meta.coreHp[0];
    };
    const rc = rate('calm'), ro = rate('open');
    check(ro > rc * (B.mult - 0.2), `drilling the open core does x${B.mult} damage (${rc.toFixed(2)} calm vs ${ro.toFixed(2)} open)`);
    // a pod that backs off before the pulse is not hurt
    const gs = new Game({ seed: 7 }); gs.startDive(); parkAboveCore(gs);
    for (let k = 1; k <= 2; k++) setCell(gs.dive, gs.dive.pod.x, gs.dive.pod.y - k, 'empty');
    gs.dive.coreBeat = { phase: 'warn', t: 0, k: 0 };
    gs.setInput('up'); for (let i = 0; i < 30; i++) gs.step(1 / 60); gs.setInput(null);
    const hs = gs.dive.hull;
    for (let i = 0; i < 60 * B.warn; i++) gs.step(1 / 60);
    check(gs.phase === 'dive' && gs.dive.hull === hs && !gs.touchingCore(), `backing off one cell dodges the pulse (hull ${hs} -> ${gs.dive.hull})`);
  }
  g.startDive();
  check(g.meta.coreHp[0] === hp1, 'core damage persists across dives');
  parkAboveCore(g);
  g.meta.coreHp[0] = 0.5;
  const shards0 = g.meta.shards;
  const ev2 = collectEvents(g, 3, 'down');
  check(g.phase === 'base' && g.lastHaul.reason === 'core' && g.lastHaul.cracked, `cracking the core ends the dive (${g.lastHaul && g.lastHaul.reason})`);
  check(g.meta.cracked[0] && g.meta.shards === shards0 + PLANETS[0].core.shards, `a cracked core pays ${PLANETS[0].core.shards} shards`);
  check(ev2.some((e) => e.type === 'core-crack'), 'core-crack fires');
  check(g.launch() && g.meta.planet === 1, 'launch goes to the next planet');
  const g2 = new Game({ seed: 3 });
  check(!g2.launch() && g2.meta.planet === 0, 'no launch before the core is cracked');
  // winning
  const g3 = new Game({ seed: 3 });
  g3.meta.planet = PLANETS.length - 1;
  g3.meta.cracked = PLANETS.map(() => true);
  const ok = g3.launch();
  check(ok && g3.meta.won && g3.events.some((e) => e.type === 'win'), 'launching from the last cracked core wins');
}

function checkShop() {
  const g = new Game({ seed: 1 });
  const u = UPGRADES.find((x) => !(x.requires || []).length);
  const cost = g.upgradeCost(u.id);
  check(cost === D.levelCost(u.cost, 0), `cost of level 1 is cost.base (${cost})`);
  check(!g.canBuy(u.id) && !g.buy(u.id), 'cannot buy without credits');
  g.meta.credits = cost + 5;
  const ev = (g.buy(u.id), g.events);
  check(g.upgradeLevel(u.id) === 1 && g.meta.credits === 5 && ev.some((e) => e.type === 'buy'), 'buying spends the cost and adds a level');
  check(g.upgradeCost(u.id) === D.levelCost(u.cost, 1), 'the next level costs more');
  const kid = UPGRADES.find((x) => (x.requires || []).length && x.unlockPlanet == null && x.requires.every((r) => g.upgradeLevel(r) < 1));
  check(kid && !g.isUnlocked(kid.id) && !(g.meta.credits = 1e9, g.canBuy(kid.id)), 'a node needs its parents');
  for (const r of kid.requires) buyWithParents(g, r);
  check(g.isUnlocked(kid.id) && g.canBuy(kid.id), 'buying the parents unlocks it');
  const gated = UPGRADES.find((x) => x.unlockPlanet > 0);
  if (gated) {
    const gg = new Game({ seed: 1 }); gg.meta.credits = 1e12;
    for (const r of gated.requires || []) buyWithParents(gg, r);
    const before = gg.isUnlocked(gated.id);
    gg.meta.planet = gated.unlockPlanet;
    check(!before && gg.isUnlocked(gated.id), `${gated.id} unlocks on planet ${gated.unlockPlanet + 1}, not before`);
  }
  const top = new Game({ seed: 1 }); top.meta.credits = 1e12;
  for (let i = 0; i < u.max; i++) top.buy(u.id);
  check(top.upgradeLevel(u.id) === u.max && top.upgradeCost(u.id) === Infinity && !top.buy(u.id), 'levels stop at max');
  // stats add / mul
  const add = UPGRADES.find((x) => x.mode === 'add' && !(x.requires || []).length);
  const mul = UPGRADES.find((x) => (x.mode === 'mul' || x.mode === 'pow') && !(x.requires || []).length);
  const mulOf = (u, n) => (u.mode === 'pow' ? Math.pow(1 + u.per, n) : 1 + n * u.per);
  const s = new Game({ seed: 1 }); s.meta.credits = 1e9;
  s.buy(add.id); s.buy(add.id); s.buy(mul.id); s.buy(mul.id); s.buy(mul.id);
  const st = s.stats();
  check(near(st[add.stat], BASE_STATS[add.stat] + 2 * add.per, 1e-6) || add.stat === mul.stat, `add upgrades add per level (${add.stat} ${st[add.stat]})`);
  check(near(st[mul.stat], BASE_STATS[mul.stat] * mulOf(mul, 3), 1e-6) || add.stat === mul.stat, `${mul.mode} upgrades multiply (${mul.stat} ${st[mul.stat]})`);
  // perks
  const pk = PERKS[0];
  if (pk) {
    const p = new Game({ seed: 1 });
    check(!p.canBuyPerk(pk.id), 'perks need shards');
    p.meta.shards = p.perkCost(pk.id);
    check(p.buyPerk(pk.id) && p.meta.shards === 0 && p.meta.perks[pk.id] === 1, 'a perk costs shards');
  }
}

function checkSave() {
  const g = new Game({ seed: 11 });
  g.meta.credits = 500;
  const bot = new Bot({ seed: 2 });
  for (const a of bot.shop(g)) if (a.type === 'buy') g.buy(a.id);
  g.startDive(); stepFor(g, 3); g.surface();
  const json = JSON.parse(JSON.stringify(g.toJSON()));
  const h = Game.fromJSON(json);
  check(JSON.stringify(h.toJSON()) === JSON.stringify(g.toJSON()), 'save round-trips through JSON');
  check(h.meta.credits === g.meta.credits && JSON.stringify(h.stats()) === JSON.stringify(g.stats()), 'a loaded save has the same credits and stats');
  const n = new Game({ seed: 11, save: json });
  check(n.meta.credits === g.meta.credits, 'new Game({save}) loads a save');
  check(!('dive' in g.toJSON()) && g.snapshotDive() === null, 'a save at base carries no dive');
  checkDugMap();
}

// The dug map (meta.dug): every cell the pod dug or passed is a bit per planet; it survives a save,
// grows over dives, and a launch to the next planet starts it empty. Old saves without it load empty.
function checkDugMap() {
  const ones = (bits) => { let n = 0; for (const b of bits) for (let v = b; v; v >>= 1) n += v & 1; return n; };
  const g = new Game({ seed: 21 });
  check(g.meta.dug.length === PLANETS.length && g.meta.dug.every((s) => s === ''), 'a new game starts with an empty dug map per planet');
  g.startDive(); g.setInput('down'); stepFor(g, 6);
  const now = g.dive.dugNow.reduce((a, v) => a + v, 0);
  const cells = g.dive.cells;
  g.surface();
  const n1 = ones(g.dugMap(0));
  check(cells > 0 && n1 >= cells && now >= cells && g.meta.dug[0].length > 0, `the dug map records the dive's cells (${cells} dug, ${n1} bits, ${now} this dive)`);
  const S = WORLD.surfaceRows, d = g.lastDive;
  let ok = true;
  for (let y = S; y < d.rows; y++) for (let x = 0; x < d.cols; x++) {
    const i = (y - S) * d.cols + x;
    if (d.dugNow[i] && !(g.dugMap(0)[i >> 3] & (1 << (i & 7)))) ok = false;
  }
  check(ok, 'every cell of the last dive is in the planet dug map');
  const h = Game.fromJSON(JSON.parse(JSON.stringify(g.toJSON())));
  check(h.meta.dug[0] === g.meta.dug[0] && ones(h.dugMap(0)) === n1, 'the dug map survives a save round trip');
  h.startDive(); h.setInput('right'); stepFor(h, 4); h.setInput('down'); stepFor(h, 4); h.surface();
  check(ones(h.dugMap(0)) > n1, `the dug map grows over dives (${n1} -> ${ones(h.dugMap(0))} bits)`);
  check(JSON.stringify(h.toJSON()).length < 20000, `a save with a dug map stays small (${JSON.stringify(h.toJSON()).length} chars)`);
  h.meta.cracked[0] = true;
  check(h.launch() && h.meta.planet === 1 && h.meta.dug[1] === '' && ones(h.dugMap(1)) === 0, 'launching to the next planet starts its dug map empty');
  const old = Game.fromJSON({ meta: { credits: 5 } });
  check(old.meta.dug.length === PLANETS.length && ones(old.dugMap(0)) === 0, 'an old save without a dug map loads with an empty one');
}

// A reload or a closed tab mid-dive must not lose the dive: the save carries its haul so far, and
// loading banks it exactly like surfacing would.
// save.js in Node: a fake localStorage (no IndexedDB here, so localStorage alone decides the status).
// Late-game tester findings: dead levels at a stat's cap, lava vs bombs, ore as the main income.
function checkLateGame() {
  // Heat Shield with the Ember Crown reaches the 90% cap before level 9: the rest is not for sale
  const g = new Game({ seed: 2 });
  const hs = D.UPGRADES.find((u) => u.id === 'heat-shield');
  g.meta.artifacts = ['ember-crown'];
  for (const r of hs.requires || []) g.meta.upgrades[r] = 1;
  g.meta.upgrades['heat-shield'] = 7; g.meta.credits = 1e9;
  check(g.stats().heatShield >= 0.9 - 1e-9 && g.atCap('heat-shield') && !g.canBuy('heat-shield') && !Number.isFinite(g.upgradeCost('heat-shield')),
    `Heat Shield at its cap (${Math.round(g.stats().heatShield * 100)}%) cannot be bought again`);
  check(!g.buy('heat-shield') && g.upgradeLevel('heat-shield') === 7, 'buying a capped level does nothing and costs nothing');
  // an old save that bought the dead levels gets them refunded once
  const save = JSON.parse(JSON.stringify(g.toJSON()));
  save.meta.upgrades['heat-shield'] = 9; save.meta.credits = 100;
  const back = D.levelCost(hs.cost, 7) + D.levelCost(hs.cost, 8);
  const l = Game.fromJSON(save);
  check(l.upgradeLevel('heat-shield') === 7 && Math.abs(l.meta.credits - (100 + back)) < 1e-6 && l.refunded === back,
    `a save with dead Heat Shield levels is refunded $${back} (level ${l.upgradeLevel('heat-shield')}, $${Math.round(l.meta.credits)})`);
  const l2 = Game.fromJSON(JSON.parse(JSON.stringify(l.toJSON())));
  check(l2.refunded === 0 && l2.meta.credits === l.meta.credits, 'the refund is paid only once');
  // every other upgrade level at its max still does something on a plain save
  const g3 = new Game({ seed: 2 });
  check(D.UPGRADES.every((u) => !g3.atCap(u.id)), 'no upgrade starts at its cap');
  // a bomb next to lava says it is bomb-proof
  const gl = lab({});
  const dl = gl.dive; setCell(dl, dl.pod.x, dl.pod.y + 1, 'lava');
  gl.meta.upgrades.bombs = 1; dl.bombs = 1; gl.events.length = 0;
  gl.bomb();
  const evl = gl.events.filter((e) => e.type === 'blocked' && e.reason === 'lava' && e.byBomb);
  check(evl.length === 1 && dl.grid[(dl.pod.y + 1) * dl.cols + dl.pod.x] === T('lava'), 'a bomb leaves lava and says it is bomb-proof');
  // on the last planet ore is worth more than its worm
  const top = Math.max(...D.PLANETS[3].bands.flatMap((b) => (b.ores || []).map(([id]) => D.TILES[id]?.value || 0)));
  check(top >= D.CRITTERS.fireworm.bounty, `Pyre's best ore (${top}) is worth at least its worm (${D.CRITTERS.fireworm.bounty})`);
}

// Saves written by earlier public builds (made by their own bots: tests/fixtures) must load
// with nothing lost, and the game must keep playing from them.
function checkOldSaves() {
  for (const build of ['2026-12-19', '2026-12-25']) checkOldSavesOf(build);
}
function checkOldSavesOf(build) {
  const url = new URL(`./fixtures/saves-public-${build}.json`, import.meta.url);
  const saves = Object.fromEntries(Object.entries(JSON.parse(readFileSync(url, 'utf8'))).map(([k, v]) => [`${build} ${k}`, v]));
  check(Object.keys(saves).length >= 4, `old saves fixture has ${Object.keys(saves).length} saves`);
  for (const [name, old] of Object.entries(saves)) {
    let g = null, err = null;
    try { g = Game.fromJSON(JSON.parse(JSON.stringify(old))); } catch (e) { err = e; }
    check(!!g && !err, `${name}: loads (${err ? err.message : 'ok'})`);
    if (!g) continue;
    const m = g.meta, o = old.meta;
    const sameUp = Object.entries(o.upgrades || {}).every(([k, v]) => (m.upgrades[k] || 0) === v);
    const coresOk = (o.coreHp || []).every((v, i) => Math.abs((m.coreHp[i] ?? -1) - (v == null ? m.coreMax[i] : v)) < 1e-6);
    const creditsOk = old.dive ? m.credits >= o.credits : Math.abs(m.credits - o.credits) < 1e-6;
    check(sameUp && coresOk && creditsOk && m.planet === o.planet && String(m.cracked) === String(o.cracked) && (m.shards || 0) === (o.shards || 0),
      `${name}: keeps planet ${o.planet}, $${Math.round(o.credits)}${old.dive ? ' (plus the banked dive)' : ''}, upgrades, core damage, cracks and shards`);
    if (old.dive) check(g.phase === 'base' && g.lastHaul && g.lastHaul.recovered, `${name}: the dive cut short is banked as a recovered haul`);
    // keep playing a few dives with the bot
    const bot = new Bot({ seed: 11 });
    let crashed = null;
    try {
      for (let i = 0; i < 3; i++) { applyShop(g, bot); if (g.phase !== 'dive') applyShop(g, bot); if (g.phase !== 'dive') break; playDive(g, bot); }
      Game.fromJSON(JSON.parse(JSON.stringify(g.toJSON())));
    } catch (e) { crashed = e; }
    check(!crashed && g.phase === 'base', `${name}: plays on for 3 dives and saves again (${crashed ? crashed.message : 'ok'})`);
  }
}

async function checkSaveStore() {
  const mem = new Map();
  let full = false;
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { if (full) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; } mem.set(k, String(v)); },
    removeItem: (k) => mem.delete(k),
  };
  try {
    const old = new Game({ seed: 3 }); old.meta.credits = 77; old.touch(1000);
    mem.set('core-sample.save', JSON.stringify(old.toJSON())); // a save from before save.js
    const st = new SaveStore();
    const l0 = await st.load();
    check(l0 && l0.meta.credits === 77, 'the old core-sample.save key still loads');
    const g = new Game({ seed: 3 }); g.meta.credits = 500;
    check(await st.write(g.toJSON()) === 'ok' && st.status === 'ok', 'a save writes and reports ok');
    check(JSON.parse(mem.get('core-sample.save.prev')).meta.credits === 77, 'the previous save is kept as core-sample.save.prev');
    mem.set('core-sample.save', '{"meta": broken');
    const l1 = await new SaveStore().load();
    check(l1 && l1.meta.credits === 77, 'a corrupt main save falls back to the previous copy');
    full = true;
    const s3 = await new SaveStore().write(g.toJSON());
    check(s3 === 'blocked', `with localStorage full and no IndexedDB the status is blocked (${s3})`);
    full = false;
    g.startDive(); g.dive.cargo = { [firstOf('ore')]: 2 }; g.dive.cargoCount = 2;
    const code = await encodeSave(g.toJSON());
    const back = await decodeSave(`  ${code}\n`);
    check(/^CS[01]\./.test(code) && back && back.meta.credits === 500 && back.dive && back.dive.cargoCount === 2, `a save code round-trips (${code.length} chars)`);
    check(await decodeSave('hello') === null && await decodeSave('CS1.!!!') === null, 'a bad save code is rejected');
  } finally { delete globalThis.localStorage; }
}

function checkInterruptedDive() {
  const ore = firstOf('ore');
  const g = lab({ seed: 21 });
  // drill into the core a little first so core damage is part of the dive
  const p = g.meta.planet;
  const coreMax = g.meta.coreHp[p];
  g.damageCore(coreMax * 0.2, true);
  const coreAfterHit = g.meta.coreHp[p];
  g.dive.cargo = { [ore]: 4 }; g.dive.cargoCount = 4;
  g.dive.found.crates = 37; g.dive.bounty = 12; g.dive.maxDepth = 30;
  const fossil = FOSSILS.find((f) => f.planet === p) || FOSSILS[0];
  const art = ARTIFACTS.find((a) => a.planet === p) || ARTIFACTS[0];
  g.dive.found.fossils.push(fossil.id); g.dive.found.fossilCredits = 50;
  g.dive.found.artifacts.push(art.id);
  const credits0 = g.meta.credits;
  const snap = JSON.parse(JSON.stringify(g.toJSON()));
  check(!!snap.dive && snap.dive.cargo[ore] === 4 && snap.dive.found.crates === 37, 'a mid-dive save carries the dive haul (cargo, crates)');

  // the reference: the same dive surfaced for real
  const ref = Game.fromJSON(JSON.parse(JSON.stringify(g.toJSON()))); // banks on load
  g.surface();
  const real = g.lastHaul;
  check(ref.recovered && ref.recovered.recovered === true && ref.phase === 'base', 'loading a mid-dive save banks the dive (recovered haul, at base)');
  check(ref.recovered && ref.recovered.total === real.total && ref.meta.credits === g.meta.credits,
    `the recovered haul pays what surfacing pays (${ref.recovered && ref.recovered.total} vs ${real.total}; credits ${ref.meta.credits} vs ${g.meta.credits})`);
  check(ref.meta.credits === credits0 + real.total && real.total >= 4 * TILES[ore].value + 37 + 12 + 50, `credits rise by the haul (${credits0} -> ${ref.meta.credits})`);
  check(near(ref.meta.coreHp[p], coreAfterHit, 1e-6) && ref.meta.coreHp[p] < coreMax, `core damage from the cut dive is kept (${coreMax} -> ${ref.meta.coreHp[p]})`);
  check(ref.meta.fossils.includes(fossil.id) && ref.meta.artifacts.includes(art.id), 'fossils and artifacts found in the cut dive are kept');
  check(ref.meta.bestDepth[p] >= 30, 'the cut dive counts for best depth');

  // nothing doubles: loading the same save twice, or re-loading the banked game, pays once
  const twice = Game.fromJSON(snap);
  check(twice.meta.credits === ref.meta.credits, 'loading the same mid-dive save twice pays the haul once each, not twice');
  const again = Game.fromJSON(JSON.parse(JSON.stringify(ref.toJSON())));
  check(!('dive' in ref.toJSON()) && again.meta.credits === ref.meta.credits && !again.recovered, 'a banked game saves without the dive, so a second load adds nothing');
  check(again.meta.fossils.filter((id) => id === fossil.id).length === 1 && again.meta.stats.oreMined === ref.meta.stats.oreMined, 'no fossil or ore stat is counted twice');

  // garbage in a dive snapshot is ignored, not crashed on
  const bad = Game.fromJSON({ ...JSON.parse(JSON.stringify(ref.toJSON())), dive: { cargo: { nope: 5, [ore]: 'x' }, found: { artifacts: ['nope'] }, bounty: -4 } });
  check(bad.meta.credits === ref.meta.credits && !bad.meta.artifacts.includes('nope'), 'a broken dive snapshot banks nothing harmful');

  // a fresh dive with nothing in it banks an empty haul and changes no credits
  const e = new Game({ seed: 5 }); e.startDive();
  const empty = Game.fromJSON(JSON.parse(JSON.stringify(e.toJSON())));
  check(empty.recovered && empty.recovered.total === 0 && empty.meta.credits === 0, 'an empty cut dive banks nothing');
}

const T0 = 1.7e12; // a realistic Date.now()
function checkIdle() {
  const mk = () => {
    const g = new Game({ seed: 1 });
    const du = upgradeFor('drones');
    if (du) { buyWithParents(g, du.id); }
    g.meta.bestDepth[0] = 100;
    g.touch(T0);
    return g;
  };
  const H = 3600 * 1000;
  const e1 = mk().idleEarnings(T0 + 1 * H);
  const e2 = mk().idleEarnings(T0 + 2 * H);
  const e10 = mk().idleEarnings(T0 + 10 * H);
  check(e1 > 0, `drones earn while away (${Math.round(e1)} in 1 h)`);
  check(e2 > e1 && near(e10, e2, 1e-6), `idle earnings cap at 2 h (${Math.round(e2)} at 2 h, ${Math.round(e10)} at 10 h)`);
  const g = mk(); const c0 = g.meta.credits; const e = g.idleEarnings(T0 + H);
  check(near(g.meta.credits, c0 + e, 1e-6), 'idle earnings are added to credits');
  const z = new Game({ seed: 1 }); z.touch(T0);
  check(z.idleEarnings(T0 + H) === 0, 'no drones, no idle earnings');
  // the Uplink Mast (idleCap stat) raises the cap by an hour per level
  const up = upgradeFor('idleCap');
  if (up) {
    const u = mk(); buyWithParents(u, up.id); u.touch(T0);
    const cap = u.stats().idleCap;
    const rate = Game.fromJSON(u.toJSON()).idleEarnings(T0 + 1 * H);
    const eu = u.idleEarnings(T0 + 10 * H);
    check(cap > 2 && near(eu, rate * cap, rate * 0.05 + 2), `the idle cap follows the idleCap stat (${cap} h: ${Math.round(eu)}, expected about ${Math.round(rate * cap)})`);
  }
}

function checkWorldGen() {
  const grid = (seed, dives = 1) => { const g = new Game({ seed }); let d; for (let i = 0; i < dives; i++) { g.startDive(); d = g.dive; g.surface(); } return d; };
  const a = grid(42); const b = grid(42); const c = grid(43);
  const same = (x, y) => x.grid.length === y.grid.length && x.grid.every((v, i) => v === y.grid[i]);
  check(same(a, b), 'world gen is deterministic for a seed');
  check(!same(a, c), 'different seeds give different worlds');
  check(a.rows === WORLD.surfaceRows + PLANETS[0].depth + (WORLD.coreRows || 6) || a.rows >= WORLD.surfaceRows + PLANETS[0].depth, `rows cover the planet depth (${a.rows})`);
  // content shows up: count kinds over the first planet
  const counts = {};
  for (const v of a.grid) { const k = TILES[TILE_IDS[v]].kind; counts[k] = (counts[k] || 0) + 1; }
  check(counts.ore > 50 && counts.fuel > 3 && counts.gas > 3 && counts.rock > 20, `planet 1 has ores, fuel, gas and rock (${JSON.stringify(counts)})`);
  // each planet generates
  for (let p = 0; p < PLANETS.length; p++) {
    const g = new Game({ seed: 9 }); g.meta.planet = p; g.startDive();
    check(!!findCore(g.dive), `${PLANETS[p].name} generates with a core`);
  }
}


// Bedrock and every undrillable tile: no fake drilling, no drilling fuel, no progress, and one 'blocked'
// per contact that says why and what unlocks it.
function checkBlocked() {
  const g = lab();
  const d = g.dive; const x = d.pod.x; const y = d.pod.y;
  setCell(d, x, y + 1, 'bedrock');
  const f0 = d.fuel;
  const ev = collectEvents(g, 3, 'down');
  const used = f0 - g.dive.fuel;
  const bl = ev.filter((e) => e.type === 'blocked');
  check(near(used, 3 * g.stats().fuelDrain, 0.08), `pushing on bedrock burns no drilling fuel (${used.toFixed(2)} in 3 s, idle burn ${(3 * g.stats().fuelDrain).toFixed(2)})`);
  check(!ev.some((e) => e.type === 'drill' || e.type === 'drill-start') && g.dive.hp[(y + 1) * d.cols + x] === 1 && !g.dive.pod.drilling, 'bedrock shows no drilling progress (no drill events, cell untouched)');
  check(bl.length === 1, `blocked fires once per contact (${bl.length} in 3 s of pushing)`);
  const b = bl[0] || {};
  check(b.reason === 'tier' && b.need === 'Diamond Bit' && b.tile === 'bedrock' && b.bomb === true && b.x === x && b.y === y + 1,
    `blocked says why and what unlocks it (${JSON.stringify(b)})`);
  check(g.dive.pod.blocked && g.dive.pod.blocked.reason === 'tier', 'pod.blocked holds the reason while the pod keeps pushing');
  g.setInput(null); g.step(STEP);
  check(g.dive.pod.blocked === null, 'pod.blocked clears when the input lets go');
  const again = collectEvents(g, 0.5, 'down').filter((e) => e.type === 'blocked');
  check(again.length === 1, 'a new push is a new contact (blocked fires again)');
  const deep = lab(); setCell(deep.dive, deep.dive.pod.x, deep.dive.pod.y + 1, 'bedrock-3');
  const bd = collectEvents(deep, 0.5, 'down').find((e) => e.type === 'blocked');
  check(bd && bd.need === 'Plasma Bit' && bd.bomb === false, `deeper bedrock names its own bit (${bd && bd.need}, bomb ${bd && bd.bomb})`);
  const gl = lab(); setCell(gl.dive, gl.dive.pod.x + 1, gl.dive.pod.y, 'lava');
  const bll = collectEvents(gl, 0.5, 'right').find((e) => e.type === 'blocked');
  check(bll && bll.reason === 'lava', `lava blocks with reason lava (${bll && bll.reason})`);
  const gf = lab(); const df = gf.dive;
  Object.assign(df.pod, { y: df.rows - 2, fy: df.rows - 2 }); df.grid[(df.rows - 2) * df.cols + df.pod.x] = 0;
  const blf = collectEvents(gf, 0.5, 'down').find((e) => e.type === 'blocked');
  check(blf && blf.reason === 'floor', `the world floor blocks with reason floor (${blf && blf.reason})`);
  const tips = D.TEXT.tips.join(' ');
  check(!/Hard rock is always drillable/.test(tips) && /bedrock/i.test(tips) && /Diamond Bit/.test(tips), 'the tips say bedrock needs a Diamond Bit and no longer claim all hard blocks drill');
}

// The planet is persistent: a fixed terrain seed per planet, the dug map carved in at every dive start.
function checkPersistentWorld() {
  const ones = (bits) => { let n = 0; for (const b of bits) for (let v = b; v; v >>= 1) n += v & 1; return n; };
  const S = WORLD.surfaceRows;
  const g = new Game({ seed: 31 });
  check(g.meta.worldSeed.every((v) => v === 0), 'a new game has no world seeds until it dives');
  g.startDive();
  const ws = g.meta.worldSeed[0];
  check(ws > 0, `the first dive makes the planet's world seed (${ws})`);
  g.setInput('down'); stepFor(g, 9); g.setInput('right'); stepFor(g, 3); g.setInput('down'); stepFor(g, 3);
  const depth1 = g.dive ? g.dive.pod.y : 0;
  g.surface();
  const terrain = (d, i) => { const k = TILES[TILE_IDS[d.grid[i]]].kind; return k === 'rock' || k === 'bedrock' || k === 'lava' ? d.grid[i] : -1; };
  const first = g.lastDive;
  let dugOpen = true, noOre = true, terrainSame = true, oreMoved = 0;
  for (let n = 0; n < 4; n++) {
    g.startDive();
    const d = g.dive; const bits = g.dugMap(0);
    if (n === 0) {
      check(g.meta.worldSeed[0] === ws, 'the world seed stays the same across dives');
      let fell = 0; stepFor(g, 4, () => { fell = g.dive.pod.y; return false; });
      check(fell >= Math.min(depth1, S + 8) - 1, `the next dive drops down the old shaft (row ${fell}, last dive reached row ${depth1})`);
    }
    for (let gr = 0; gr < PLANETS[0].depth; gr++) for (let x = 0; x < d.cols; x++) {
      const bit = gr * d.cols + x; const i = (S + gr) * d.cols + x;
      const dug = (bits[bit >> 3] >> (bit & 7)) & 1;
      if (dug && d.grid[i] !== 0) dugOpen = false;
      if (dug && TILES[TILE_IDS[d.grid[i]]].kind === 'ore') noOre = false;
      if (!dug && !first.dugNow[bit] && terrain(first, i) !== -1 && terrain(first, i) !== d.grid[i] && !['ore', 'fossil', 'artifact'].includes(TILES[TILE_IDS[d.grid[i]]].kind)) { terrainSame = false; if (!globalThis.__tw) { globalThis.__tw = 1; console.log(`     terrain moved at ${x},${S + gr}: ${TILE_IDS[first.grid[i]]} -> ${TILE_IDS[d.grid[i]]}`); } }
      if (!dug && (TILES[TILE_IDS[d.grid[i]]].kind === 'ore') !== (TILES[TILE_IDS[first.grid[i]]].kind === 'ore')) oreMoved++;
    }
    g.setInput(n % 2 ? 'left' : 'down'); stepFor(g, 5); g.setInput('down'); stepFor(g, 4);
    if (g.phase === 'dive') g.surface();
  }
  check(dugOpen, 'every dug cell is open at the start of later dives (the world matches the dug map)');
  check(noOre, 'ore never regrows in dug cells');
  check(terrainSame, 'hard rock, bedrock and lava stay where they were (fixed terrain per planet)');
  check(oreMoved > 0, `ore, pickups and hazards regrow in undug ground each dive (${oreMoved} ore cells changed)`);
  // a bomb crater and a cleared gas pocket are part of the map too
  const save = JSON.parse(JSON.stringify(g.toJSON()));
  const h = Game.fromJSON(save);
  check(h.meta.worldSeed[0] === ws && ones(h.dugMap(0)) === ones(g.dugMap(0)), 'world seed and dug map survive a save');
  h.startDive();
  const same = (a, b) => a.grid.every((v, i) => v === b.grid[i]);
  const g2 = Game.fromJSON(save); g2.startDive();
  check(same(h.dive, g2.dive), 'the same save dives into the same world');
  const old = Game.fromJSON({ meta: { credits: 5, dug: [g.meta.dug[0]] } });
  old.startDive();
  check(old.meta.worldSeed[0] > 0 && JSON.stringify(old.toJSON()).length < 20000, 'an old save without a world seed gets one on its next dive');
  // the base map draws meta.dug: it must equal the open cells the pod made (ice that refroze is taken back out)
  const gi = lab();
  const di = gi.dive; setCell(di, di.pod.x, di.pod.y + 1, 'ice');
  gi.setInput('down'); stepFor(gi, 1.5, () => gi.dive.pod.y > di.pod.y); gi.setInput('right'); stepFor(gi, 2); gi.setInput(null);
  stepFor(gi, (TILES.ice.refreeze || 6) + 3);
  const ib = (di.pod.y >= 0) && gi.dive.grid.some((v) => v === T('ice'));
  const bitsI = gi.dugMap(gi.meta.planet); let consistent = true;
  for (let i = 0; i < gi.dive.grid.length; i++) {
    const yy = (i / gi.dive.cols) | 0; if (yy < S) continue;
    const bit = (yy - S) * gi.dive.cols + (i % gi.dive.cols);
    if ((bitsI[bit >> 3] >> (bit & 7)) & 1 && gi.dive.grid[i] !== 0) consistent = false;
  }
  check(ib && consistent, 'refrozen ice leaves the dug map, so the map never shows a tunnel that is not there');
}

// Shop tooltips read upgradePreview(id): its numbers must be exactly what stats() gives after buying.
function checkPreview() {
  const bad = [];
  for (const u of UPGRADES) {
    const g = new Game({ seed: 3 }); g.meta.bestDepth[0] = 120;
    for (const r of u.requires || []) buyWithParents(g, r);
    for (let l = 0; l < Math.min(u.max ?? 1, 4); l++) {
      const pv = g.upgradePreview(u.id);
      const before = g.stats()[u.stat];
      if (!pv || typeof pv.text !== 'string' || !pv.text) { bad.push(`${u.id}: no text`); break; }
      if (!near(pv.now, before, 1e-9)) bad.push(`${u.id} L${l}: now ${pv.now} vs ${before}`);
      if (!buyWithParents(g, u.id)) { bad.push(`${u.id}: could not buy`); break; }
      const after = g.stats()[u.stat];
      if (!near(pv.next, after, 1e-9)) bad.push(`${u.id} L${l}: next ${pv.next} vs stats ${after}`);
      if (u.mode === 'pow' && !near(after / before, 1 + u.per, 1e-9)) bad.push(`${u.id} L${l}: x${(after / before).toFixed(3)} vs ${1 + u.per}`);
      const pct = /(\d+)% (faster|less|more)/.exec(u.desc);
      if (pct && u.mode === 'pow' && Math.abs(Math.abs(u.per) * 100 - +pct[1]) > 1e-9) bad.push(`${u.id}: desc says ${pct[1]}%, per is ${u.per}`);
    }
    const top = new Game({ seed: 3 }); top.meta.upgrades[u.id] = u.max;
    const pm = top.upgradePreview(u.id);
    if (pm.next !== null) bad.push(`${u.id}: maxed preview has a next`);
  }
  check(bad.length === 0, `upgradePreview matches stats() for every upgrade, and "X% per level" is X% every level${bad.length ? ` (${bad.slice(0, 6).join('; ')})` : ''}`);
  const g = new Game({ seed: 3 });
  const dp = [];
  for (let l = 0; l < 5; l++) { const pv = g.upgradePreview('drill-power'); dp.push(Math.round(pv.rel * 1000) / 10); buyWithParents(g, 'drill-power'); }
  check(dp.every((r) => r === 25), `Drill Bit is +25% drill speed on each of its first levels (${dp.join(', ')}%)`);
  const fp = new Game({ seed: 3 }).upgradePreview('fuel-tank');
  check(/fuel/.test(fp.text) && fp.lines.some((l) => /while drilling/.test(l)), `the fuel tank preview reads in fuel units and explains the drilling burn (${fp.text} | ${fp.lines.join(' ')})`);
  check(PERKS.every((p) => { const gg = new Game({ seed: 3 }); const pv = gg.perkPreview(p.id); gg.meta.shards = 99; gg.buyPerk(p.id); return near(pv.next, gg.stats()[p.stat], 1e-9); }), 'perkPreview matches stats() for every perk');
  // drones: droneRateIf(1) is exactly the rate after buying one more
  const dg = new Game({ seed: 3 }); dg.meta.bestDepth[0] = 140;
  const ifOne = dg.droneRateIf(1);
  buyWithParents(dg, upgradeFor('drones').id);
  check(ifOne > 0 && near(dg.droneRate(), ifOne, 1e-12) && dg.upgradePreview(upgradeFor('drones').id).text.includes('$'), `droneRateIf(1) predicts the rate after buying a drone ($${ifOne.toFixed(2)}/s)`);
  dg.meta.bestDepth[0] = 240;
  check(dg.droneRate() > ifOne * 1.5, `drone income scales with best depth ($${ifOne.toFixed(2)}/s at 140 m, $${dg.droneRate().toFixed(2)}/s at 240 m)`);
}

// Damage carries a cause, and a wreck says what did it.
function checkHurtSource() {
  const g = lab();
  const d = g.dive; setCell(d, d.pod.x, d.pod.y + 1, 'gas');
  const ev = collectEvents(g, 2, 'down');
  const h = ev.find((e) => e.type === 'hurt');
  check(h && h.source === 'gas' && h.dmg > 0, `gas damage says hurt source gas (${h && h.source})`);
  const gc = lab(); const dc = gc.dive;
  const type = Object.keys(CRITTERS)[0];
  dc.critters = [{ id: 1, type, x: dc.pod.x + 1, y: dc.pod.y, fx: dc.pod.x + 1, fy: dc.pod.y, hp: 50, maxHp: 50, dir: 'left', acc: 0, hitCd: 0 }];
  setCell(dc, dc.pod.x + 1, dc.pod.y, 'empty');
  const hc = collectEvents(gc, 1.5).find((e) => e.type === 'hurt');
  check(hc && hc.source === `critter:${type}`, `a critter bite says hurt source critter:<id> (${hc && hc.source})`);
  const gw = lab(); const dw = gw.dive; dw.hull = 1; dw.cargo = { [D.ORES[0]]: 2 }; dw.cargoCount = 2;
  setCell(dw, dw.pod.x, dw.pod.y + 1, 'gas');
  collectEvents(gw, 2, 'down');
  check(gw.lastHaul && gw.lastHaul.reason === 'wreck' && gw.lastHaul.wreckCause === 'gas', `a wreck names its cause (${gw.lastHaul && gw.lastHaul.wreckCause})`);
  const gl = lab(); const dl = gl.dive; dl.hull = 2;
  setCell(dl, dl.pod.x + 1, dl.pod.y, 'lava');
  const evl = collectEvents(gl, 3);
  check(gl.lastHaul && gl.lastHaul.wreckCause === 'lava' && evl.some((e) => e.type === 'heat' && e.source === 'lava'), `heat says its source and a lava wreck says lava (${gl.lastHaul && gl.lastHaul.wreckCause})`);
  const gs = lab(); gs.surface();
  check(gs.lastHaul.wreckCause === null, 'a dive that did not wreck has no wreck cause');
}

// ------------------------------------------------------------------ bot campaigns
// Applies the bot's base actions; returns number of buys.
function applyShop(g, bot) {
  let buys = 0;
  for (const a of bot.shop(g)) {
    if (a.type === 'buy') { if (g.buy(a.id)) buys++; } else if (a.type === 'perk') g.buyPerk(a.id);
    else if (a.type === 'launch') g.launch();
    else if (a.type === 'dive') g.startDive();
  }
  return buys;
}
function playDive(g, bot) {
  let t = 0;
  let acc = 0;
  while (g.phase === 'dive' && t < 900) {
    acc += STEP;
    if (acc >= STEP * 3 - 1e-9) {
      acc = 0;
      const a = bot.decide(g, STEP * 3);
      if (a) {
        if (a.type === 'input') g.setInput(a.dir);
        else if (a.type === 'bomb') g.bomb();
        else if (a.type === 'surface') g.surface();
      }
    }
    if (g.phase !== 'dive') break;
    g.step(STEP); t += STEP;
  }
  return t;
}

function campaign(seed, maxDives = 400) {
  const g = new Game({ seed });
  const bot = new Bot({ seed });
  const res = { seed, dives: [], cracks: [], won: false, reasons: {}, visits: PLANETS.map(() => 0), dronePay: null };
  const droneUp = UPGRADES.find((u) => u.stat === 'drones');
  for (let i = 0; i < maxDives && !g.meta.won; i++) {
    // the first time the player can afford the first drone: how long would it take to pay itself back?
    if (droneUp && res.dronePay == null && g.upgradeLevel(droneUp.id) === 0 && g.meta.credits >= g.upgradeCost(droneUp.id)) {
      const gain = g.droneRateIf(1) - g.droneRate();
      res.dronePay = gain > 0 ? g.upgradeCost(droneUp.id) / gain : Infinity;
      res.droneDepth = g.meta.bestDepth[g.meta.planet];
      res.droneDive = i;
    }
    applyShop(g, bot);
    if (g.meta.won) break;
    if (g.phase !== 'dive') applyShop(g, bot); // after a launch, shop again on the new planet
    if (g.phase !== 'dive') { res.stuck = true; break; }
    const planet = g.meta.planet;
    const c0 = g.meta.credits;
    const t = playDive(g, bot);
    const h = g.lastHaul || {};
    res.reasons[h.reason] = (res.reasons[h.reason] || 0) + 1;
    res.dives.push({ planet, t, credits: g.meta.credits - c0, reason: h.reason, depth: h.depth || 0, lost: h.lostCount || 0 });
    // a visit: a dive that spent real time on the core (2% of its HP or more) or cracked it
    if (!g.meta.cracked[planet] || h.cracked) if (h.coreDamage >= 0.02 * (h.coreMax || 1) || h.cracked) res.visits[planet] += 1;
    if (h.cracked || (g.meta.cracked[planet] && !res.cracks[planet])) {
      res.cracks[planet] = { dive: res.dives.length, upgrades: Object.values(g.meta.upgrades).reduce((a, b) => a + b, 0) };
    }
  }
  // a final launch after the last crack wins
  if (!g.meta.won && g.meta.cracked[PLANETS.length - 1]) g.launch();
  res.won = !!g.meta.won;
  return res;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const fmt = (v, w = 6) => String(v).padStart(w);

// Campaigns are independent: run them on worker threads (one per core) so 20 seeds stay fast.
async function runCampaigns(seeds) {
  const nw = Math.max(1, Math.min(seeds.length, os.availableParallelism ? os.availableParallelism() : os.cpus().length));
  if (nw === 1 || process.env.NO_WORKERS) return seeds.map((s) => campaign(s));
  const chunks = Array.from({ length: nw }, (_, i) => seeds.filter((_, j) => j % nw === i));
  const parts = await Promise.all(chunks.map((chunk) => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { seeds: chunk } });
    w.once('message', resolve); w.once('error', reject);
    w.once('exit', (code) => { if (code) reject(new Error(`campaign worker exited ${code}`)); });
  })));
  const bySeed = new Map(parts.flat().map((r) => [r.seed, r]));
  return seeds.map((s) => bySeed.get(s));
}

async function checkBot(nSeeds) {
  const t0 = Date.now();
  const runs = await runCampaigns(Array.from({ length: nSeeds }, (_, i) => (i + 1) * 7919));
  const secs = (Date.now() - t0) / 1000;
  console.log(`\nbalance: ${nSeeds} bot campaigns in ${secs.toFixed(1)} s`);
  console.log(' seed  crack1 crack2 crack3 crack4  dives  won  medDive  wreck%  fuel% surf%  ups@crack');
  for (const r of runs) {
    const c = PLANETS.map((_, i) => (r.cracks[i] ? r.cracks[i].dive : '-'));
    const n = r.dives.length;
    const pct = (k) => `${Math.round(100 * (r.reasons[k] || 0) / Math.max(1, n))}`;
    console.log(`${fmt(r.seed)} ${c.map((x) => fmt(x)).join(' ')} ${fmt(n)} ${fmt(r.won ? 'yes' : 'no', 4)} ${fmt(median(r.dives.map((d) => d.t)).toFixed(0), 7)}s ${fmt(pct('wreck'), 6)} ${fmt(pct('fuel'), 6)} ${fmt(pct('surface'), 5)}  ${r.cracks.map((x) => (x ? x.upgrades : '-')).join('/')}`);
  }
  // credits per dive over time (averaged over seeds, by dive bucket)
  const buckets = [[1, 5], [6, 15], [16, 30], [31, 60], [61, 100], [101, 160], [161, 400]];
  const line = buckets.map(([a, b]) => {
    const xs = runs.flatMap((r) => r.dives.slice(a - 1, b).map((d) => d.credits));
    return xs.length ? `${a}-${b}: ${Math.round(xs.reduce((x, y) => x + y, 0) / xs.length)}` : null;
  }).filter(Boolean);
  console.log(`credits per dive: ${line.join(' | ')}`);
  const perPlanet = PLANETS.map((p, i) => {
    const ds = runs.flatMap((r) => r.dives.filter((d) => d.planet === i));
    return `${p.name}: ${ds.length ? Math.round(median(ds.map((d) => d.t))) : '-'} s median, ${ds.length ? Math.round(median(ds.map((d) => d.depth))) : '-'} m`;
  });
  console.log(`dives by planet: ${perPlanet.join(' | ')}`);
  // Design targets that are not hard checks: warn so the content designer sees them.
  PLANETS.forEach((p, i) => {
    const ds = runs.flatMap((r) => r.dives.filter((d) => d.planet === i));
    const m = median(ds.map((d) => d.t));
    if (ds.length && (m < 40 || m > 200)) console.log(`WARN ${p.name}: median dive ${Math.round(m)} s is outside 40-200 s (GAME.md: a dive lasts 1 to 3 minutes)`);
    const per = runs.map((r) => (r.cracks[i] ? r.cracks[i].dive - (i ? (r.cracks[i - 1] || { dive: 0 }).dive : 0) : NaN)).filter(Number.isFinite);
    if (per.length) console.log(`     ${p.name}: cracked after ${median(per)} dives on the planet (median; min ${Math.min(...per)}, max ${Math.max(...per)})`);
  });
  const allDives = runs.flatMap((r) => r.dives);
  const crack1 = runs.map((r) => (r.cracks[0] ? r.cracks[0].dive : Infinity));
  const wins = runs.map((r) => (r.won ? r.dives.length : Infinity));
  const med = median(allDives.map((d) => d.t));
  const wrecks = allDives.filter((d) => d.reason === 'wreck').length / Math.max(1, allDives.length);
  console.log(`summary: crack planet 1 median ${median(crack1)} dives (min ${Math.min(...crack1)}, max ${Math.max(...crack1)}), win median ${median(wins)} dives (max ${Math.max(...wins)}), median dive ${med.toFixed(0)} s, wrecks ${(wrecks * 100).toFixed(0)}%\n`);
  check(crack1.every((n) => n >= 6 && n <= 25), `the bot cracks planet 1 in 6 to 25 dives (${crack1.join(', ')})`);
  const visits = runs.map((r) => r.visits[0]);
  const pays = runs.map((r) => r.dronePay);
  console.log(`     core visits to crack: ${PLANETS.map((_, i) => median(runs.map((r) => r.visits[i]))).join(' / ')} (median per planet); first drone affordable at dive ${median(runs.map((r) => r.droneDive))}, best ${median(runs.map((r) => r.droneDepth))} m, payback ${Math.round(median(pays))} s (max ${Math.round(Math.max(...pays))} s)`);
  console.log(`     dry tanks: ${(100 * allDives.filter((d) => d.reason === 'fuel').length / Math.max(1, allDives.length)).toFixed(0)}% of dives, ${allDives.reduce((a, d) => a + d.lost, 0)} pieces lost in all`);
  check(median(crack1) >= 8 && median(crack1) <= 16 && crack1.every((n) => n >= 6 && n <= 20), `target: planet 1 cracked in 8 to 16 dives (median ${median(crack1)})`);
  check(visits.every((n) => n >= 1 && n <= 4), `planet 1's core cracks within 4 visits once reached (${visits.join(', ')})`);
  check(pays.every((v) => v != null && v < 240), `the first drone pays back in under 4 minutes of play when first affordable (${pays.map((v) => Math.round(v)).join(', ')} s)`);
  check(median(wins) >= 35 && median(wins) <= 90 && runs.every((r) => r.won && r.dives.length <= 100), `target: the game is won in 35 to 90 dives (median ${median(wins)})`);
  check(med >= 60 && med <= 150, `target: the median dive lasts 60 to 150 s (${med.toFixed(0)} s)`);
  check(runs.every((r) => r.won && r.dives.length < 160), `the bot wins in under 160 dives (${runs.map((r) => (r.won ? r.dives.length : 'no')).join(', ')})`);
  check(med >= 40 && med <= 200, `the median dive lasts 40 to 200 s (${med.toFixed(0)} s)`);
  check(wrecks < 0.2, `the bot rarely wrecks (${(wrecks * 100).toFixed(0)}%)`);
  check(runs.every((r) => !r.stuck), 'the bot never gets stuck at base');
  check(secs < 120, `the campaigns run fast enough (${secs.toFixed(1)} s on ${os.cpus().length} cores)`);
}

function checkIdlePlayer() {
  // The idle player never acts: nothing happens at base, and a dive with no input earns nothing.
  const g = new Game({ seed: 5 });
  const idle = new Bot({ playing: false });
  check(idle.shop(g).length === 0, 'the idle player takes no actions at base');
  for (let i = 0; i < 60 * 60; i++) g.step(STEP);
  check(g.meta.credits === 0 && g.meta.planet === 0 && g.phase === 'base', 'an idle player makes no progress at base');
  g.startDive();
  playDive(g, idle);
  check(g.phase === 'base' && g.lastHaul && g.lastHaul.total === 0 && g.meta.planet === 0, `an idle dive ends with nothing (${g.lastHaul && g.lastHaul.reason}, ${g.lastHaul && g.lastHaul.total})`);
}

if (!isMainThread) {
  parentPort.postMessage(workerData.seeds.map((seed) => campaign(seed)));
} else {
  const nSeeds = Number(process.argv[2] || process.env.SEEDS || 20);
  group('data', checkData);
  group('facing', checkFacing);
  group('drill', checkDrill);
  group('fuel', checkFuel);
  group('hull', checkHull);
  group('cargo and bedrock', checkCargoAndBedrock);
  group('blocked', checkBlocked);
  group('persistent world', checkPersistentWorld);
  group('preview', checkPreview);
  group('hurt source', checkHurtSource);
  group('core', checkCore);
  group('shop', checkShop);
  group('save', checkSave);
  group('interrupted dive', checkInterruptedDive);
  group('old public saves', checkOldSaves);
  group('late game', checkLateGame);
  try { await checkSaveStore(); } catch (e) { check(false, `save store: threw ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`); }
  group('idle earnings', checkIdle);
  group('world gen', checkWorldGen);
  group('idle player', checkIdlePlayer);
  try { await checkBot(nSeeds); } catch (e) { check(false, `bot campaigns: threw ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`); }

  if (failures.length) { console.log(`PLAYTEST FAIL (${failures.length})`); for (const f of failures) console.log(`  - ${f}`); process.exit(1); }
  console.log('PLAYTEST PASS');
}
