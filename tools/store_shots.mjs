// Takes the itch.io store screenshots from the real game: node tools/store_shots.mjs [outDir]
// A Node bot plays a campaign to make real saves at the moments worth showing; the page loads each
// save, a bot plays in the page, and the shot is taken at 1280x720 x1.5 (1920x1080), saved as JPEG.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { serve } from './serve.mjs';
import { Game } from '../game/js/logic.js';
import { Bot } from '../game/js/bot.js';

const OUT = process.argv[2] || 'itch/screenshots';
const { chromium } = createRequire(import.meta.url)('playwright');
const STEP = 1 / 60;

// --- real saves from a bot campaign -------------------------------------------------------
function campaignSaves(seed = 31) {
  const g = new Game({ seed }); const bot = new Bot({ seed });
  const shop = () => { for (const a of bot.shop(g)) { if (a.type === 'buy') g.buy(a.id); else if (a.type === 'perk') g.buyPerk(a.id); else if (a.type === 'launch') g.launch(); else if (a.type === 'dive') g.startDive(); } };
  const saves = {};
  const keep = (k) => { if (!saves[k]) saves[k] = JSON.parse(JSON.stringify(g.toJSON())); };
  for (let i = 0; i < 120 && !g.meta.won; i++) {
    if (g.meta.planet === 0 && i === 5) keep('ferrum');
    if (g.meta.planet === 1 && g.meta.coreHp[1] < 0.6 * g.meta.coreMax[1]) keep('glacies-core');
    if (g.meta.planet === 2) keep('verdance');
    if (g.meta.planet === 3) keep('pyre');
    shop(); if (g.phase !== 'dive') shop(); if (g.phase !== 'dive') break;
    let t = 0, acc = 0;
    while (g.phase === 'dive' && t < 900) {
      acc += STEP;
      if (acc >= STEP * 3 - 1e-9) { acc = 0; const a = bot.decide(g, STEP * 3); if (a) { if (a.type === 'input') g.setInput(a.dir); else if (a.type === 'bomb') g.bomb(); else if (a.type === 'surface') g.surface(); } }
      g.step(STEP); t += STEP;
    }
  }
  return saves;
}

const saves = campaignSaves();
console.log('saves:', Object.keys(saves).join(', '));
fs.mkdirSync(OUT, { recursive: true });
const server = await serve('game');
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
const errors = [];

async function page0() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 });
  page.on('pageerror', (e) => errors.push(String(e)));
  // a returning player: the first-dive hints are already seen, sound off
  await page.addInitScript(() => {
    localStorage.setItem('core-sample.hints', JSON.stringify({ drill: 1, sideways: 1, hover: 1, core: 1, critter: 1, surface: 1, bedrock: 1 }));
  });
  await page.goto(base);
  await page.waitForSelector('body[data-ready="1"]');
  return page;
}
async function load(page, save) {
  await page.evaluate((s) => { window.__pw.cont(s); window.__pw.ui.modals.close(); }, save);
  await page.waitForTimeout(400);
}
// Plays in the page with the real bot for `secs` seconds of real time (or until `until` holds).
async function botPlay(page, secs, until = null) {
  await page.evaluate(async ({ secs, until }) => {
    const { Bot } = await import('./js/bot.js');
    const bot = new Bot({ seed: 5 });
    const g = window.__pw.game;
    const stop = until ? new Function('g', `return (${until})`) : () => false;
    const t0 = performance.now();
    while (performance.now() - t0 < secs * 1000 && g.phase === 'dive' && !stop(g)) {
      const a = bot.decide(g, 0.05);
      if (a && a.type === 'input') window.__pw.setInput(a.dir);
      else if (a && a.type === 'bomb') window.__pw.bomb();
      await new Promise((r) => setTimeout(r, 50));
    }
    window.__pw.setInput(null);
  }, { secs, until });
  await page.waitForTimeout(1200); // let pickup flashes settle
}
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality: 93 });

// Puts the pod on top of the core (hpFrac: set the core's HP, or null to keep the save's).
async function parkOnCore(page, hpFrac) {
  await page.evaluate((hpFrac) => {
    const g = window.__pw.game, d = g.dive, p = d.planet;
    const xs = d.coreCells.map((i) => i % d.cols), top = d.coreTop;
    const x = xs[(xs.length / 2) | 0];
    for (let y = top - 8; y < top; y++) { d.grid[y * d.cols + x] = 0; d.seen[y * d.cols + x] = 1; }
    d.critters = d.critters.filter((c) => c.y < top - 10);
    g.moveTo(x, top - 1, 'down', 0.01, false); d.pod.fx = x; d.pod.fy = top - 1;
    if (hpFrac != null) { g.meta.coreHp[p] = d.coreMax * hpFrac; for (const i of d.coreCells) d.hp[i] = hpFrac; }
  }, hpFrac);
}

{ // 1: a Ferrum dive
  const page = await page0();
  await load(page, saves.ferrum);
  await page.evaluate(() => window.__pw.dive());
  await botPlay(page, 26);
  await shot(page, '1-dive');
  await page.close();
}
{ // 2: the core fights back (warning) on Glacies
  const page = await page0();
  await load(page, saves['glacies-core']);
  await page.evaluate(() => window.__pw.dive());
  await page.waitForTimeout(300);
  await parkOnCore(page, null); // the save's own core damage
  await page.evaluate(() => window.__pw.setInput('down'));
  await page.waitForFunction(() => { const b = window.__pw.game.dive?.coreBeat; return b && b.phase === 'warn' && b.t > 0.6; }, null, { timeout: 15000 });
  await shot(page, '2-core-fight');
  await page.close();
}
{ // 3: the core cracking on Verdance
  const page = await page0();
  await load(page, saves.verdance);
  await page.evaluate(() => window.__pw.dive());
  await page.waitForTimeout(300);
  await parkOnCore(page, 0.004);
  await page.evaluate(() => window.__pw.setInput('down'));
  await page.waitForFunction(() => window.__pw.scene.crackActive?.(), null, { timeout: 15000 });
  await page.waitForTimeout(700);
  await shot(page, '3-core-cracked');
  await page.close();
}
{ // 4: the rig (upgrade tree) at base on Verdance, with the dug map
  const page = await page0();
  await load(page, saves.verdance);
  await page.waitForTimeout(600);
  await shot(page, '4-upgrades');
  await page.close();
}
{ // 5: a Pyre dive
  const page = await page0();
  await load(page, saves.pyre);
  await page.evaluate(() => window.__pw.dive());
  await botPlay(page, 34);
  await shot(page, '5-pyre-dive');
  await page.close();
}
if (process.env.CHECK_PYRE_BASE) { // not a store shot: the Pyre rig, to check the yellow text
  const page = await page0();
  await load(page, saves.pyre);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/check-pyre-base.png` });
  await page.close();
}
await browser.close();
server.close();
if (errors.length) { console.log('page errors:\n' + errors.join('\n')); process.exit(1); }
console.log(`store shots in ${OUT}`);
