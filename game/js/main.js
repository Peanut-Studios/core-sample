// Wires the rules (logic.js), the canvas (scene.js) and the page together.
import { RULES } from './data.js';
import { Game } from './logic.js';
import { Scene, loadSprites, W, H } from './scene.js';

const $ = (id) => document.getElementById(id);
const STEP = 1 / 60;
const params = new URLSearchParams(location.search);
const BEST_KEY = 'slime-smack.best'; // SAMPLE: rename per game

const state = { phase: 'title', game: new Game(1) }; // title | play | over

const bestScore = () => Number(localStorage.getItem(BEST_KEY) || 0);

function render() {
  const g = state.game;
  $('score').textContent = `${g.score}`;
  $('best').textContent = `${bestScore()}`;
  let h = '';
  for (let i = 0; i < RULES.hearts; i++) h += `<img src="assets/sprites/heart.png" class="px ${i < g.hearts ? '' : 'gone'}" alt="">`;
  $('hearts').innerHTML = h;
}

function modal(html) { $('modalCard').innerHTML = html; $('modal').classList.add('on'); }
function closeModal() { $('modal').classList.remove('on'); }
function banner(text, kind = '') {
  const el = $('banner');
  el.className = `banner ${kind}`;
  el.textContent = text;
  void el.offsetWidth;
  el.classList.add('show');
}

function start() {
  const seed = params.has('seed') ? Number(params.get('seed')) : Math.floor(Math.random() * 1e9);
  state.game = new Game(seed);
  state.phase = 'play';
  closeModal();
  banner('GO!');
  render();
}

function smack(lane) {
  if (state.phase !== 'play') return;
  const hit = state.game.smack(lane);
  scene.handle(state.game.events);
  const btn = document.querySelector(`[data-lane="${lane}"]`);
  btn.classList.add(hit ? 'flash' : 'miss');
  setTimeout(() => btn.classList.remove('flash', 'miss'), 120);
  render();
  checkOver();
}

function checkOver() {
  const g = state.game;
  if (!g.over || state.phase !== 'play') return;
  state.phase = 'over';
  const newBest = g.score > bestScore();
  if (newBest) localStorage.setItem(BEST_KEY, String(g.score));
  banner('GAME OVER', 'lose');
  setTimeout(() => modal(`<h1>GAME OVER</h1><p>You smacked <b>${g.score}</b> slimes${newBest ? ' — new best!' : '.'}</p>
    <button class="btn gold fight" data-act="start">PLAY AGAIN</button>`), 900);
  render();
}

let last = performance.now();
let acc = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (state.phase === 'play') {
    acc += dt;
    while (acc >= STEP) {
      acc -= STEP;
      state.game.step(STEP);
      scene.handle(state.game.events);
      if (state.game.events.length) render();
      checkOver();
    }
  }
  scene.update(dt);
  scene.draw();
  requestAnimationFrame(frame);
}

document.addEventListener('click', (ev) => {
  const t = ev.target.closest('[data-lane],[data-act]');
  if (!t) return;
  if (t.dataset.lane !== undefined) smack(Number(t.dataset.lane));
  else if (t.dataset.act === 'start') start();
});
document.addEventListener('keydown', (ev) => {
  const n = Number(ev.key);
  if (n >= 1 && n <= RULES.lanes) smack(n - 1);
  else if (ev.code === 'Space' && state.phase !== 'play') { ev.preventDefault(); start(); }
});

// Tooltips: any element with data-tip (HTML allowed).
const tip = $('tip');
document.addEventListener('mousemove', (ev) => {
  const el = ev.target.closest('[data-tip]');
  if (!el) { tip.classList.remove('on'); return; }
  tip.innerHTML = el.dataset.tip;
  tip.classList.add('on');
  tip.style.left = `${Math.min(window.innerWidth - tip.offsetWidth - 8, ev.clientX + 14)}px`;
  tip.style.top = `${Math.min(window.innerHeight - tip.offsetHeight - 8, ev.clientY + 16)}px`;
});

// Whole-number scale for the canvas so pixels stay square.
function fit() {
  const wide = window.innerWidth > 1060;
  const avail = wide ? window.innerWidth - 32 - 14 - 420 : window.innerWidth - 40;
  const availH = window.innerHeight - 70 - 140;
  const s = Math.max(1, Math.min(4, Math.floor(avail / W), Math.max(2, Math.floor(availH / H))));
  document.documentElement.style.setProperty('--s', s);
  scene.scale = s;
}

$('lanes').innerHTML = Array.from({ length: RULES.lanes }, (_, i) => `<button class="btn lane" data-lane="${i}">SMACK<kbd>${i + 1}</kbd></button>`).join('');
const sprites = await loadSprites(['slime', 'heart', 'coin', 'grass', 'tree']);
await document.fonts.ready;
const scene = new Scene($('scene'), sprites, $('floaters'));
fit();
window.addEventListener('resize', fit);
render();
modal(`<div class="hero-row"><img src="assets/sprites/slime.png" class="px" alt=""></div><h1>SLIME<br>SMACK</h1>
  <p>Smack the slime's lane before it escapes.</p><button class="btn gold fight" data-act="start">PLAY</button>`);
requestAnimationFrame(frame);

// Hooks for the browser smoke test (tests/smoke.mjs). Keep these.
window.__pw = { state, start, smack };
document.body.dataset.ready = '1';
