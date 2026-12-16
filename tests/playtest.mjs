// Automated playtest. Run: node tests/playtest.mjs
// Rule checks on the pure logic, then the bot plays whole games.
// Exit code 0 = pass, 1 = fail. Update the bot when the mechanic changes;
// never delete checks to make it pass.
// SAMPLE: these checks are for "Slime Smack". Write your game's own.
import fs from 'node:fs';
import { RULES, FACING, mustFlip } from '../game/js/data.js';
import { Game } from '../game/js/logic.js';
import { Bot } from '../game/js/bot.js';

const STEP = 1 / 60;
const failures = [];
function check(ok, what) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
}

function untilSpawn(g) { for (let i = 0; i < 600 && g.lane < 0; i++) g.step(STEP); return g.lane; }

function checkRules() {
  const g = new Game(1);
  const lane = untilSpawn(g);
  check(lane >= 0 && lane < RULES.lanes, 'a slime spawns in a lane');
  const w = g.window;
  check(g.smack(lane) && g.score === 1, 'smacking the right lane scores');
  check(g.window < w, 'it speeds up after a smack');
  const l2 = untilSpawn(g);
  check(!g.smack((l2 + 1) % RULES.lanes) && g.hearts === RULES.hearts - 1, 'a wrong lane costs a heart');
  const h = new Game(2);
  untilSpawn(h);
  for (let i = 0; i < 600 && h.hearts === RULES.hearts; i++) h.step(STEP);
  check(h.hearts === RULES.hearts - 1, 'an escaped slime costs a heart');
  const a = new Game(3); const b = new Game(4);
  const seq = (x) => { const out = []; for (let i = 0; i < 8; i++) { out.push(untilSpawn(x)); x.smack(x.lane); } return out.join(); };
  check(seq(a) !== seq(b), 'two seeds give different games');
}

function play(seed, bot, maxSeconds = 600) {
  const g = new Game(seed);
  while (!g.over && g.elapsed < maxSeconds) {
    g.step(STEP);
    const act = bot.decide(g, STEP);
    if (act) g.smack(act.lane);
  }
  return g;
}

// Every character sprite declares which way it looks, and mustFlip turns it around.
function checkFacing() {
  const sprites = fs.readdirSync('game/assets/sprites').map((f) => f.replace('.png', ''));
  const props = ['heart', 'coin', 'grass', 'tree']; // SAMPLE: icons and scenery that never face anyone
  const missing = sprites.filter((id) => !props.includes(id) && !['left', 'right', 'front'].includes(FACING[id]));
  check(missing.length === 0, `every character sprite declares its facing${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`);
  check(mustFlip('left', 'right') && mustFlip('right', 'left') && !mustFlip('right', 'right') && !mustFlip('front', 'left'), 'mustFlip mirrors only sprites that look the wrong way');
}

checkRules();
checkFacing();
const g = play(12345, new Bot());
console.log(`bot: score=${g.score} hearts=${g.hearts} time=${g.elapsed.toFixed(1)}s`);
check(g.over, 'the game ends');
check(g.score >= 10, `bot smacks at least 10 slimes (got ${g.score})`);
check(g.elapsed > 20 && g.elapsed < 240, `a game lasts 20 s to 4 min for the bot (${g.elapsed.toFixed(0)} s)`);
const idle = play(12345, new Bot({ playing: false }));
check(idle.over && idle.score === 0 && idle.elapsed < 15, 'idle player loses fast');
let total = 0;
for (let s = 1; s <= 100; s++) total += play(s * 7919, new Bot({ seed: s })).score;
console.log(`balance: 100 bot games, avg score ${(total / 100).toFixed(1)}`);

if (failures.length) { console.log(`PLAYTEST FAIL (${failures.length})`); process.exit(1); }
console.log('PLAYTEST PASS');
