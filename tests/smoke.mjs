// Browser smoke test: serves the game, lets the playtest bot play dives and buy upgrades
// through real clicks, fails on any script error, and saves screenshots to build/screens/.
// Run: node tests/smoke.mjs [dir]   (dir defaults to game/; verify.sh passes build/web)
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { serve } from '../tools/serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const dir = process.argv[2] || 'game';
const OUT = 'build/screens';
const DIVES = 3;
fs.mkdirSync(OUT, { recursive: true });

const server = await serve(dir);
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
const errors = [];
const failures = [];
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what); };
const started = Date.now();
const log = (...a) => console.log(`  [${((Date.now() - started) / 1000).toFixed(0)}s]`, ...a);

async function newPage(viewport = { width: 1280, height: 720 }) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  page.on('requestfailed', (r) => errors.push(`request failed: ${r.url()}`));
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()}: ${r.url()}`); });
  return page;
}
async function open(page, query) {
  await page.goto(`${base}?${query}`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 15000 });
  await page.waitForTimeout(400);
}
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png` });
const visible = async (page, sel) => { const el = await page.$(sel); return !!el && (await el.isVisible()); };
const state = (page) => page.evaluate(() => {
  const g = window.__pw.game;
  return { phase: g.phase, credits: g.meta.credits, dives: g.meta.totalDives ?? g.meta.dives, planet: g.meta.planet,
    time: g.dive ? g.dive.time : 0, over: g.dive ? g.dive.over : false, upgrades: JSON.stringify(g.meta.upgrades),
    earned: g.meta.stats ? g.meta.stats.creditsEarned : 0 };
});
// Click whatever closes the open modal (haul, crack, offline earnings...). Returns true if it clicked.
async function closeModals(page) {
  for (const sel of ['[data-act="continue"]', '[data-act="launch"]', '[data-act="close"]']) {
    const els = await page.$$(sel);
    for (const el of els) if (await el.isVisible()) { await el.click(); await page.waitForTimeout(250); return true; }
  }
  return false;
}
async function centre(page, sel) {
  const el = await page.$(sel);
  if (!el || !(await el.isVisible())) return null;
  const b = await el.boundingBox();
  return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null;
}

// Plays one dive with real input: holds D-pad buttons with the mouse and clicks bomb/surface.
async function playDive(page, { deepShot } = {}) {
  let held = null;
  let lastT = 0;
  let shot3 = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 70000) {
    // one round trip: read the state and ask the bot (the bot only reads the game; input goes through the page)
    const { s, act } = await page.evaluate((last) => {
      const g = window.__pw.game;
      const st = { phase: g.phase, time: g.dive ? g.dive.time : 0 };
      const a = g.phase === 'dive' ? window.__bot.decide(g, Math.max(0.016, st.time - last)) : null;
      return { s: st, act: a };
    }, lastT);
    if (s.phase !== 'dive') break;
    lastT = s.time;
    if (act && act.type === 'input' && act.dir !== held) {
      if (held) await page.mouse.up();
      held = null;
      if (act.dir) {
        const c = await centre(page, `[data-dir="${act.dir}"]`);
        if (c) { await page.mouse.move(c.x, c.y); await page.mouse.down(); held = act.dir; }
      }
    } else if (act && (act.type === 'bomb' || act.type === 'surface')) {
      if (held) { await page.mouse.up(); held = null; }
      const c = await centre(page, `[data-act="${act.type}"]`);
      if (c) await page.mouse.click(c.x, c.y);
    }
    if (!shot3 && s.time > 6) { await shot(page, '3-dive'); shot3 = true; }
    if (deepShot && s.time > 30 && !deepShot.done) { await shot(page, '4-dive-deep'); deepShot.done = true; }
    await page.waitForTimeout(40);
  }
  if (held) await page.mouse.up();
  return (await state(page)).phase !== 'dive';
}

// Does the base actions from bot.shop with real clicks. Returns the number of upgrades bought by click.
async function shopByClicks(page) {
  let bought = 0;
  for (let k = 0; k < 4 && (await closeModals(page)); k++);
  const acts = await page.evaluate(() => window.__bot.shop(window.__pw.game));
  for (const a of acts) {
    if (a.type === 'buy' || a.type === 'perk') {
      const sel = a.type === 'buy' ? `[data-buy="${a.id}"]` : `[data-perk="${a.id}"]`;
      const before = await page.evaluate(({ t, id }) => (t === 'buy' ? window.__pw.game.upgradeLevel(id) : (window.__pw.game.meta.perks[id] || 0)), { t: a.type, id: a.id });
      const el = await page.$(sel);
      if (!el) { log(`no ${sel} on the page`); continue; }
      await el.scrollIntoViewIfNeeded();
      await el.click({ timeout: 5000 });
      await page.waitForTimeout(120);
      const after = await page.evaluate(({ t, id }) => (t === 'buy' ? window.__pw.game.upgradeLevel(id) : (window.__pw.game.meta.perks[id] || 0)), { t: a.type, id: a.id });
      if (after > before) bought++;
      else log(`click on ${sel} did not buy it`);
    } else if (a.type === 'launch') {
      const c = await centre(page, '[data-act="launch"]');
      if (c) await page.mouse.click(c.x, c.y);
      await page.waitForTimeout(400);
      await closeModals(page);
    }
  }
  return bought;
}

try {
  // ---------------------------------------------------------------- title, base, three dives
  const page = await newPage();
  await open(page, 'seed=4242&fresh&speed=4');
  await shot(page, '1-title');
  await page.evaluate(async () => { const m = await import('./js/bot.js'); window.__bot = new m.Bot({ seed: 4242 }); });
  await page.click('[data-act="new"]');
  await page.waitForTimeout(500);
  await closeModals(page);
  await shot(page, '2-base');
  const s0 = await state(page);
  check(s0.phase === 'base', `New game opens the base (${s0.phase})`);
  let boughtByClick = 0;
  let divesDone = 0;
  let hauled = false;
  const deepShot = { done: false };
  for (let i = 0; i < DIVES; i++) {
    boughtByClick += await shopByClicks(page);
    if (i === 1) await shot(page, '6-shop-after');
    const c = await centre(page, '[data-act="dive"]');
    if (!c) { check(false, 'the DIVE button is visible at base'); break; }
    await page.mouse.click(c.x, c.y);
    await page.waitForTimeout(300);
    const sd = await state(page);
    if (sd.phase !== 'dive') { check(false, `clicking DIVE starts a dive (${sd.phase})`); break; }
    const ended = await playDive(page, { deepShot: i === DIVES - 1 ? deepShot : null });
    if (!ended) { check(false, `dive ${i + 1} ends within 70 s at speed 4`); break; }
    divesDone++;
    await page.waitForTimeout(900); // haul tally counts up
    if (!hauled && (await visible(page, '[data-act="continue"]'))) { await shot(page, '5-haul'); hauled = true; }
    for (let k = 0; k < 4 && (await closeModals(page)); k++);
    log(`dive ${i + 1}: ${JSON.stringify(await page.evaluate(() => { const h = window.__pw.game.lastHaul; return h && { reason: h.reason, total: h.total, depth: h.depth, time: Math.round(h.time) }; }))}`);
  }
  if (!deepShot.done) await shot(page, '4-dive-deep');
  const s1 = await state(page);
  log(`after ${divesDone} dives: credits ${s1.credits}, earned ${s1.earned}, upgrades ${s1.upgrades}`);
  check(divesDone === DIVES, `the bot plays ${DIVES} dives through the page (${divesDone})`);
  check(hauled, 'the haul summary shows after a dive');
  check(s1.earned > 0 || s1.credits > 0, `credits went up (earned ${s1.earned})`);
  boughtByClick += await shopByClicks(page);
  check(boughtByClick >= 1, `upgrades bought by clicking cards (${boughtByClick})`);
  check(s1.phase === 'base', 'the bot is back at base');

  // ---------------------------------------------------------------- codex
  const codex = await centre(page, '[data-act="codex"]');
  if (codex) {
    await page.mouse.click(codex.x, codex.y);
    await page.waitForTimeout(500);
    await shot(page, '7-codex');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await closeModals(page);
  } else check(false, 'a codex button [data-act="codex"] is on the page');
  await page.close();

  // ---------------------------------------------------------------- late game save
  const late = await newPage();
  await open(late, 'save=late&speed=4&seed=4242');
  for (let k = 0; k < 3 && (await closeModals(late)); k++);
  const sl = await state(late);
  check(sl.planet >= 2, `?save=late loads a late save (planet ${sl.planet + 1})`);
  await shot(late, '8-late');
  const cd = await centre(late, '[data-act="dive"]');
  if (cd) {
    await late.mouse.click(cd.x, cd.y);
    await late.evaluate(async () => { const m = await import('./js/bot.js'); window.__bot = new m.Bot({ seed: 7 }); });
    const t0 = Date.now();
    let held = null;
    while (Date.now() - t0 < 8000) {
      const a = await late.evaluate(() => (window.__pw.game.phase === 'dive' ? window.__bot.decide(window.__pw.game, 0.1) : null));
      if (a && a.type === 'input' && a.dir !== held) {
        if (held) await late.mouse.up();
        held = null;
        const c = a.dir && (await centre(late, `[data-dir="${a.dir}"]`));
        if (c) { await late.mouse.move(c.x, c.y); await late.mouse.down(); held = a.dir; }
      }
      await late.waitForTimeout(50);
    }
    if (held) await late.mouse.up();
    await shot(late, '8-late-dive');
  }
  await late.close();

  // ---------------------------------------------------------------- narrow layout
  const narrow = await newPage({ width: 390, height: 844 });
  await open(narrow, 'seed=4242&fresh');
  await shot(narrow, '9-narrow-title');
  const nb = await narrow.$('[data-act="new"]');
  if (nb) { await nb.click(); await narrow.waitForTimeout(500); await closeModals(narrow); }
  await shot(narrow, '9-narrow');
  const overflow = await narrow.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 2, `the narrow layout has no sideways scroll (${overflow}px)`);
  await narrow.close();

  // ---------------------------------------------------------------- keyboard flow, the whole rig, the wreck card
  // A wrecked dive with many kinds of ore: the card must fit with CONTINUE fully in view, and say what did it.
  async function wreckCard(pg) {
    await pg.evaluate(() => { const m = window.__pw.ui.modals; while (m.current) m.cont(); window.__pw.dive(); });
    await pg.waitForTimeout(300);
    await pg.evaluate(() => {
      const g = window.__pw.game, d = g.dive;
      d.cargo = { copper: 6, iron: 4, quartz: 2, silver: 2 }; d.cargoCount = 14; d.found.crates = 40; d.bounty = 25;
      d.hull = 1;
      if (typeof g.hurt === 'function') g.hurt(50, 'gas'); else g.endDive('wreck');
    });
    await pg.waitForTimeout(3200);
    return pg.evaluate(() => {
      const b = document.querySelector('.m-haul [data-act="continue"]')?.getBoundingClientRect();
      const txt = document.getElementById('modalCard')?.textContent || '';
      return { inView: !!b && b.top >= 0 && b.left >= 0 && b.bottom <= window.innerHeight && b.right <= window.innerWidth, reason: window.__pw.game.lastHaul?.reason, cause: /Wrecked by /.test(txt), box: b && [Math.round(b.top), Math.round(b.bottom), window.innerHeight] };
    });
  }
  for (const vp of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    const kp = await newPage(vp);
    await open(kp, 'seed=4242&fresh');
    await kp.click('[data-act="new"]');
    await kp.waitForTimeout(400);
    await kp.keyboard.press('Enter'); // closes the intro card
    await kp.waitForTimeout(300);
    const tag = `${vp.width}x${vp.height}`;
    if (vp.width === 1280) {
      check(await kp.evaluate(() => !window.__pw.ui.modals.open), 'Enter closes the intro card');
      // every part of the rig is on screen without scrolling at 1280x720
      const rig = await kp.evaluate(() => {
        const wrap = document.getElementById('treeWrap').getBoundingClientRect();
        const cards = [...document.querySelectorAll('[data-buy]')];
        const out = cards.filter((c) => { const r = c.getBoundingClientRect(); return r.bottom > wrap.bottom + 1 || r.top < wrap.top - 1 || r.bottom > window.innerHeight; }).map((c) => c.dataset.buy);
        return { n: cards.length, out };
      });
      check(rig.n > 20 && rig.out.length === 0, `the whole rig is in view at 1280x720 (${rig.n} parts, hidden: ${rig.out.join(', ') || 'none'})`);
      const bombsIn = await kp.evaluate(() => { const r = document.querySelector('[data-buy="bombs"]')?.getBoundingClientRect(); return !!r && r.bottom <= window.innerHeight && r.top >= 0; });
      check(bombsIn, 'the Charges (bomb) card is in view at base');
      // buy a part by clicking, then Enter dives (focus never keeps the card)
      await kp.evaluate(() => { window.__pw.game.meta.credits = 500; });
      await kp.waitForTimeout(100);
      const lv0 = await kp.evaluate(() => window.__pw.game.upgradeLevel('fuel-tank'));
      await kp.click('[data-buy="fuel-tank"]');
      await kp.waitForTimeout(150);
      await kp.keyboard.press('Enter');
      await kp.waitForTimeout(300);
      const k1 = await kp.evaluate(() => ({ phase: window.__pw.game.phase, lv: window.__pw.game.upgradeLevel('fuel-tank') }));
      check(k1.phase === 'dive' && k1.lv === lv0 + 1, `Enter starts a dive after a purchase (phase ${k1.phase}, level ${lv0} -> ${k1.lv})`);
      // bedrock: a short note at the top of the stage
      await kp.evaluate(() => window.__pw.ui.handle([{ type: 'blocked', x: 5, y: 9, tile: 'bedrock', reason: 'tier', need: 'diamond-bit' }]));
      await kp.waitForTimeout(100);
      const note = await kp.evaluate(() => { const n = document.getElementById('stageNote'); return n.classList.contains('on') ? n.textContent : ''; });
      check(/BEDROCK/.test(note) && /bomb/.test(note), `blocked by bedrock shows a note (${note.trim()})`);
      // fuel-out: Enter on the haul card continues, the card names the winch loss
      await kp.evaluate(() => { const d = window.__pw.game.dive; d.cargo = { copper: 6, iron: 3 }; d.cargoCount = 9; d.fuel = 0.02; });
      await kp.waitForTimeout(2200);
      const fuelCard = await kp.evaluate(() => ({ kind: window.__pw.ui.modals.current?.kind, txt: document.getElementById('modalCard')?.textContent || '' }));
      check(fuelCard.kind === 'haul' && /Emergency winch/.test(fuelCard.txt), `a dry tank shows the haul card with the winch line (${fuelCard.kind})`);
      await shot(kp, '13-haul-fuel');
      await kp.keyboard.press('Enter');
      await kp.waitForTimeout(300);
      check(await kp.evaluate(() => window.__pw.ui.modals.current?.kind !== 'haul'), 'Enter continues from the haul card');
      for (let k = 0; k < 3 && (await closeModals(kp)); k++);
      await kp.keyboard.press('Enter');
      await kp.waitForTimeout(300);
      check(await kp.evaluate(() => window.__pw.game.phase === 'dive'), 'and Enter again starts the next dive');
      await kp.evaluate(() => window.__pw.surface());
      await kp.waitForTimeout(1200);
    }
    const w = await wreckCard(kp);
    await shot(kp, `14-wreck-${tag}`);
    check(w.reason === 'wreck' && w.inView, `the wreck card's CONTINUE is fully in view at ${tag} (${JSON.stringify(w.box)})`);
    check(w.cause, `the wreck card says what wrecked the pod at ${tag}`);
    await kp.close();
  }

  // a late save (Core Tech on top): every part can still be scrolled into view, with a "more below" chip
  const lr = await newPage();
  await open(lr, 'save=late&seed=4242');
  for (let k = 0; k < 3 && (await closeModals(lr)); k++);
  const lateRig = await lr.evaluate(async () => {
    const wrap = document.getElementById('treeWrap');
    const chip = document.getElementById('treeBox').classList.contains('more');
    const scrolls = wrap.scrollHeight > wrap.clientHeight + 6;
    let unreachable = [];
    for (const c of document.querySelectorAll('[data-buy]')) {
      c.scrollIntoView({ block: 'nearest' });
      const r = c.getBoundingClientRect(), w = wrap.getBoundingClientRect();
      if (r.top < w.top - 1 || r.bottom > w.bottom + 1) unreachable.push(c.dataset.buy);
    }
    wrap.scrollTop = 0;
    return { chip, scrolls, unreachable };
  });
  check(lateRig.unreachable.length === 0 && (!lateRig.scrolls || lateRig.chip), `in a late save every part is reachable and an overflow shows "more below" (scrolls ${lateRig.scrolls}, chip ${lateRig.chip})`);
  await lr.close();

  // ---------------------------------------------------------------- saves: a reload mid-dive keeps the dive
  const sv = await newPage();
  await open(sv, 'seed=4242&speed=4');
  await sv.click('[data-act="new"]');
  await sv.waitForTimeout(500);
  for (let k = 0; k < 3 && (await closeModals(sv)); k++);
  check(await visible(sv, '#saveInd'), 'the save indicator is in the top bar');
  const dv = await centre(sv, '[data-act="dive"]');
  if (dv) await sv.mouse.click(dv.x, dv.y);
  await sv.waitForTimeout(1200);
  const expect = await sv.evaluate(async () => {
    const { ORES, TILES } = await import('./js/data.js');
    const g = window.__pw.game, d = g.dive;
    if (!d) return null;
    const ore = ORES[0];
    d.cargo = { [ore]: 5 }; d.cargoCount = 5; d.found.crates = 33;
    return { credits: g.meta.credits + Math.round(5 * TILES[ore].value * d.stats.oreMult) + 33, dives: g.meta.totalDives, coreHp: g.meta.coreHp[g.meta.planet] };
  });
  check(!!expect, 'a dive is running before the reload');
  await sv.reload();
  await sv.waitForSelector('body[data-ready="1"]', { timeout: 15000 });
  await sv.waitForTimeout(400);
  const contTxt = await sv.evaluate(() => document.querySelector('.m-title [data-act="continue"]')?.textContent || '');
  check(/\$[\d,]+/.test(contTxt) && contTxt.includes('last dive'), `the title's Continue shows the world and credits with the cut dive (${contTxt.replace(/\s+/g, ' ').trim()})`);
  await sv.click('[data-act="continue"]');
  await sv.waitForTimeout(1500);
  const rec = await sv.evaluate(() => ({ kind: window.__pw.ui.modals.current?.kind, text: document.getElementById('modalCard')?.textContent || '' }));
  check(rec.kind === 'haul' && /RECOVERED/.test(rec.text), `Continue shows the recovered dive in the haul modal (${rec.kind})`);
  await shot(sv, '10-recovered');
  for (let k = 0; k < 3 && (await closeModals(sv)); k++);
  const after = await state(sv);
  check(expect && after.phase === 'base' && after.credits === expect.credits, `the reload banked the dive (credits ${after.credits}, expected ${expect && expect.credits})`);
  await sv.waitForTimeout(300);
  await sv.reload();
  await sv.waitForSelector('body[data-ready="1"]', { timeout: 15000 });
  await sv.click('[data-act="continue"]');
  await sv.waitForTimeout(600);
  const again = await state(sv);
  const kind2 = await sv.evaluate(() => window.__pw.ui.modals.current?.kind || null);
  check(expect && again.credits === expect.credits && kind2 !== 'haul', `a second reload does not pay the dive twice (credits ${again.credits})`);
  await shot(sv, '10-saved-topbar');
  await sv.close();

  // ---------------------------------------------------------------- saves: localStorage full -> IndexedDB
  const qp = await newPage();
  await qp.addInitScript(() => { Storage.prototype.setItem = function setItem() { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); }; });
  await open(qp, 'seed=4242&speed=4');
  await qp.click('[data-act="new"]');
  await qp.waitForTimeout(500);
  for (let k = 0; k < 3 && (await closeModals(qp)); k++);
  const qs = await qp.evaluate(async () => { window.__pw.game.meta.credits = 1234; return window.__pw.save(); });
  const qInd = await qp.evaluate(() => document.getElementById('saveInd').dataset.status);
  check(qs === 'backup-only' && qInd === 'backup-only', `with localStorage full the game still saves to IndexedDB (${qs}, indicator ${qInd})`);
  await qp.reload();
  await qp.waitForSelector('body[data-ready="1"]', { timeout: 15000 });
  await qp.waitForTimeout(300);
  const qHasCont = await visible(qp, '[data-act="continue"]');
  if (qHasCont) await qp.click('[data-act="continue"]');
  await qp.waitForTimeout(400);
  const qAfter = await state(qp);
  check(qHasCont && qAfter.credits === 1234, `after a reload the IndexedDB save loads (credits ${qAfter.credits})`);
  await qp.close();

  // ---------------------------------------------------------------- saves: all storage blocked -> warning and save code
  const bp = await newPage();
  await bp.addInitScript(() => {
    Storage.prototype.setItem = function setItem() { throw new DOMException('blocked', 'SecurityError'); };
    IDBFactory.prototype.open = function open() { throw new DOMException('blocked', 'SecurityError'); };
  });
  await open(bp, 'seed=4242&speed=4');
  await bp.click('[data-act="new"]');
  await bp.waitForTimeout(500);
  for (let k = 0; k < 3 && (await closeModals(bp)); k++);
  const bs = await bp.evaluate(async () => { window.__pw.game.meta.credits = 4321; return window.__pw.save(); });
  await bp.waitForTimeout(200);
  check(bs === 'blocked' && (await visible(bp, '.save-ind.warn')), `with all storage blocked the indicator warns (${bs})`);
  await shot(bp, '11-blocked');
  await bp.click('#saveInd');
  await bp.waitForTimeout(300);
  check(/BLOCKED/.test(await bp.evaluate(() => document.getElementById('modalCard').textContent)), 'the warning opens an explanation');
  await bp.click('.m-savehelp [data-act="export"]');
  await bp.waitForTimeout(500);
  const code = await bp.evaluate(() => document.getElementById('codeBox')?.value || '');
  check(/^CS[01]\./.test(code), `the save code is shown (${code.length} chars)`);
  await shot(bp, '11-save-code');
  await bp.close();

  // ---------------------------------------------------------------- saves: import a save code from settings
  const ip = await newPage();
  await open(ip, 'seed=4242&speed=4');
  await ip.click('[data-act="new"]');
  await ip.waitForTimeout(500);
  for (let k = 0; k < 3 && (await closeModals(ip)); k++);
  await ip.click('[data-act="settings"]');
  await ip.waitForTimeout(300);
  await shot(ip, '12-settings');
  await ip.click('.m-settings [data-act="import"]');
  await ip.waitForTimeout(300);
  await ip.fill('#importBox', 'not a code');
  await ip.click('[data-act="import-go"]');
  await ip.waitForTimeout(300);
  check(await visible(ip, '#importNote.err'), 'a bad save code is refused with a message');
  await ip.fill('#importBox', code);
  await ip.click('[data-act="import-go"]');
  await ip.waitForTimeout(400);
  await ip.click('[data-act="yes"]');
  await ip.waitForTimeout(500);
  for (let k = 0; k < 3 && (await closeModals(ip)); k++);
  const imp = await state(ip);
  check(imp.credits === 4321 && imp.phase === 'base', `importing the save code loads it (credits ${imp.credits})`);
  const stored = await ip.evaluate(() => JSON.parse(localStorage.getItem('core-sample.save') || 'null')?.meta?.credits);
  check(stored === 4321, `the imported save is written to storage (${stored})`);
  await ip.close();
} catch (e) {
  failures.push(String(e));
  console.log(`FAIL ${e}`);
}
check(errors.length === 0, `no script errors${errors.length ? `: ${[...new Set(errors)].slice(0, 8).join(' | ')}` : ''}`);
await browser.close();
server.close();
console.log(`smoke took ${((Date.now() - started) / 1000).toFixed(0)} s`);
if (failures.length) { console.log('SMOKE FAIL'); process.exit(1); }
console.log(`SMOKE PASS (screenshots in ${OUT}/)`);
