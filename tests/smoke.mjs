// Browser smoke test: serves the game, lets the playtest bot play a whole game
// through real clicks, fails on any script error, and saves screenshots.
// Run: node tests/smoke.mjs [dir]   (dir defaults to game/; verify.sh passes build/web)
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { serve } from '../tools/serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const dir = process.argv[2] || 'game';
const OUT = 'build/screens';
fs.mkdirSync(OUT, { recursive: true });

const server = await serve(dir);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('requestfailed', (r) => errors.push(`request failed: ${r.url()}`));
const failures = [];
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what); };

try {
  await page.goto(`http://127.0.0.1:${server.address().port}/?seed=4242`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 15000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/1-title.png` });
  await page.evaluate(async () => { const m = await import('./js/bot.js'); window.__bot = new m.Bot(); });
  await page.click('[data-act="start"]');
  // SAMPLE: the bot watches the game state and clicks the real lane buttons.
  let shot = false;
  for (let i = 0; i < 4000; i++) {
    const s = await page.evaluate(() => ({ phase: window.__pw.state.phase, score: window.__pw.state.game.score }));
    if (s.phase !== 'play') break;
    const act = await page.evaluate(() => window.__bot.decide(window.__pw.state.game, 0.05));
    if (act) await page.click(`[data-lane="${act.lane}"]`);
    if (!shot && s.score >= 5) { await page.screenshot({ path: `${OUT}/2-play.png` }); shot = true; }
    await page.waitForTimeout(30);
  }
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${OUT}/3-over.png` });
  const score = await page.evaluate(() => window.__pw.state.game.score);
  console.log(`smoke: score ${score}`);
  check((await page.evaluate(() => window.__pw.state.phase)) === 'over', 'the bot plays a whole game by clicking the real page');
  check(score >= 5, 'the bot scores in the browser');
  check(await page.isVisible('#modal.on [data-act="start"]'), 'the game over screen offers a new game');
} catch (e) {
  failures.push(String(e));
  console.log(`FAIL ${e}`);
}
check(errors.length === 0, `no script errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
await browser.close();
server.close();
if (failures.length) { console.log('SMOKE FAIL'); process.exit(1); }
console.log(`SMOKE PASS (screenshots in ${OUT}/)`);
