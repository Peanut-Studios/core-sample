// Wires the rules (logic.js), the canvas (scene.js), the sound (audio.js) and the page (ui*.js):
// a fixed-step loop, input, saving, and the hooks for the browser smoke test.
import { WORLD, PLANETS, UPGRADES } from './data.js';
import { Game } from './logic.js';
import { Scene } from './scene.js';
import { Audio } from './audio.js';
import { UI } from './ui.js';
import { $, iconSvg } from './ui-util.js';
import { SaveStore } from './save.js';
import { SaveIndicator, SaveCodes } from './ui-save.js';

const STEP = WORLD.step || 1 / 60;
const SAVE_KEY = 'core-sample.save';
const AUDIO_KEY = 'core-sample.audio';
const params = new URLSearchParams(location.search);
const SPEED = Math.max(1, Math.min(64, Number(params.get('speed')) || 1));
const FRESH = params.has('fresh');
const SEED = params.has('seed') ? Number(params.get('seed')) >>> 0 : null;
const C = WORLD.cell || 20;

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

const state = { phase: 'title', game: null, saveEnabled: params.get('save') !== 'late' };
const saves = new SaveStore({ key: SAVE_KEY });
const audio = new Audio();
const ui = new UI({ audio, speed: SPEED, fresh: FRESH });
const scene = new Scene($('scene'), $('floaters'));

// ---------------------------------------------------------------- audio settings
try {
  const a = JSON.parse(store.get(AUDIO_KEY) || 'null');
  if (a) { audio.setMuted(!!a.muted); if (typeof a.volume === 'number') audio.setVolume(a.volume); }
} catch { /* ignore */ }
function saveAudio() { store.set(AUDIO_KEY, JSON.stringify({ muted: audio.muted, volume: audio.volume })); }
function syncMute() {
  const b = $('muteBtn');
  b.classList.toggle('off', audio.muted);
  b.querySelector('.ci').innerHTML = iconSvg(audio.muted ? 'speaker-off' : 'speaker');
  document.querySelector('.toggle[data-act="mute"]')?.classList.toggle('on', !audio.muted);
}
function toggleMute() { audio.setMuted(!audio.muted); saveAudio(); syncMute(); if (!audio.muted) audio.ui('click'); }

// ---------------------------------------------------------------- saves
// save.js writes every save to localStorage and IndexedDB; saves.latest is the newest valid copy.
const saveInd = new SaveIndicator(saves);
let blockWarned = false;
saves.onChange = (st, saved) => {
  saveInd.update(st, saved);
  if (st === 'blocked' && !blockWarned && state.phase === 'play') {
    blockWarned = true;
    ui.toast('hazard-sign', 'Your browser is blocking saves. Click <b>NOT SAVING</b> for a save code.', 'bad');
  }
};
function readSave() {
  if (FRESH) return null;
  if (params.get('save') === 'late') return lateSave();
  return saves.latest || null;
}
let saveT = 0;
function save() {
  const g = state.game;
  if (!g || state.phase !== 'play' || !state.saveEnabled) return null;
  saveT = 0;
  g.touch(Date.now());
  let data;
  try { data = g.toJSON(); } catch { return null; }
  return saves.write(data);
}
const saveInfo = () => ({ status: saves.status, lastSaved: saves.lastSaved });
const codes = new SaveCodes({ ui, audio, saves, game: () => state.game, load: (obj) => { state.saveEnabled = true; continueGame(obj); } });

// A debug save on world 3 with a decent rig (?save=late, for screenshots and the smoke test).
function lateSave() {
  const g = new Game({ seed: SEED ?? 4242 });
  const m = g.meta;
  const lv = {
    'drill-power': 12, 'diamond-bit': 1, 'plasma-bit': 1, 'core-breaker': 5, 'harmonic-drill': 3,
    'fuel-tank': 12, 'fuel-injector': 5, 'cell-adapter': 4, 'idle-governor': 4, 'reserve-tank': 2,
    'hull-plating': 9, 'gas-filter': 5, 'critter-armor': 4, 'heat-shield': 3,
    'cargo-bay': 12, compactor: 4, 'wreck-insurance': 2, radar: 4, 'ore-scanner': 2, 'artifact-sense': 1,
    bombs: 4, 'bomb-radius': 1, thrusters: 4, 'auto-repair': 2, 'drone-bay': 5, 'drone-chip': 4, 'drone-uplink': 1,
    'market-value': 9, 'crate-bonus': 4, bounty: 2, appraiser: 2,
  };
  for (const u of UPGRADES) if (lv[u.id]) m.upgrades[u.id] = Math.min(u.max ?? 1, lv[u.id]);
  m.planet = 2;
  m.cracked = PLANETS.map((_, i) => i < 2);
  m.coreHp = PLANETS.map((p, i) => (i < 2 ? 0 : i === 2 ? Math.round(p.core.hp * 0.62) : p.core.hp));
  m.bestDepth = PLANETS.map((p, i) => (i < 2 ? p.depth * 2 : i === 2 ? 214 : 0));
  m.credits = 48250; m.shards = 3;
  m.perks = { 'resonant-bit': 2, 'deep-tanks': 1, 'ore-magnet': 1 };
  m.artifacts = ['tuning-fork', 'surveyor-lens', 'rust-idol', 'iron-heart', 'snow-lantern', 'hollow-bell', 'violet-compass', 'spore-chalice'];
  m.fossils = ['rustshell', 'plate-crawler', 'coil-snail', 'frost-skipper', 'glass-eel', 'tusk-mole', 'canopy-glider'];
  m.dives = 6; m.totalDives = 41;
  m.stats = { ...m.stats, oreMined: 1830, creditsEarned: 412000, cellsDrilled: 9100, bombsUsed: 37, wrecks: 3 };
  m.lastSeen = 0;
  return g.toJSON();
}

// ---------------------------------------------------------------- flow
function begin(game, { first = false, offline = 0, recovered = null } = {}) {
  state.game = game;
  state.phase = 'play';
  scene.setGame(game);
  ui.setGame(game);
  document.body.dataset.phase = game.phase;
  ui.setPhase(game.phase);
  acc = 0;
  if (first) ui.modals.intro(game.meta.planet, { first: true });
  if (recovered) ui.modals.haul(recovered, () => ui.refreshBase(true));
  if (game.refunded > 0) ui.toast('coins', `Refunded <b>$${Math.round(game.refunded).toLocaleString('en-US')}</b> for upgrade levels that did nothing`, 'good');
  if (offline > 0) ui.modals.offline(offline.credits ?? offline, offline.secs ?? 0);
  save();
}

function newGame() {
  state.game = null; // nothing to save until the new game begins (that save replaces the old one)
  ui.modals.close();
  const g = new Game({ seed: SEED ?? undefined });
  g.touch(Date.now());
  begin(g, { first: true });
}

// A save taken mid-dive banks that dive on load (Game.fromJSON -> bankDive): shown as a recovered haul.
const worthShowing = (h) => !!h && (h.total > 0 || h.artifacts.length > 0 || h.fossils.length > 0 || h.coreDamage > 0);
function continueGame(obj) {
  const s = obj || readSave();
  ui.modals.close();
  if (!s) { newGame(); return; }
  let g;
  try { g = Game.fromJSON(s); } catch { newGame(); return; }
  const last = g.meta.lastSeen || 0;
  const credits = last ? g.idleEarnings(Date.now()) : 0;
  g.touch(Date.now());
  begin(g, { offline: credits > 0 ? { credits, secs: (Date.now() - last) / 1000 } : 0, recovered: worthShowing(g.recovered) ? g.recovered : null });
}

function showTitle() {
  state.phase = 'title';
  document.body.dataset.phase = 'title';
  const s = readSave();
  let info = '';
  if (s) {
    let m = s.meta;
    try { m = Game.fromJSON(s).meta; } catch { /* show the raw numbers */ }
    const p = PLANETS[m.planet | 0] || PLANETS[0];
    info = `${p.name}, dive ${(m.totalDives | 0) + 1}, $${Math.floor(m.credits || 0).toLocaleString('en-US')}${s.dive ? ' + last dive' : ''}`;
  }
  ui.modals.title({ save: !!s, info });
}

function dive() {
  const g = state.game;
  if (!g || g.phase !== 'base' || ui.modals.open || state.pendingHaul) return false;
  releaseAll();
  const ok = g.startDive();
  if (ok) { ui.setPhase('dive'); ui.nextTip(); save(); }
  else audio.ui('deny');
  return ok;
}
function buy(id) {
  const g = state.game;
  if (!g) return false;
  if (!g.buy(id)) { audio.ui('deny'); denyShake(`[data-buy="${id}"]`); return false; }
  ui.retip?.();
  save();
  return true;
}
function buyPerk(id) {
  const g = state.game;
  if (!g) return false;
  if (!g.buyPerk(id)) { audio.ui('deny'); denyShake(`[data-perk="${id}"]`); return false; }
  ui.retip?.();
  save();
  return true;
}
function denyShake(sel) {
  const el = document.querySelector(sel);
  if (!el) return;
  el.classList.remove('deny'); void el.offsetWidth; el.classList.add('deny');
}
function surface() { const ok = state.game?.surface(); releaseAll(); return ok; }
function bomb() { return state.game?.bomb() || false; }
function launch() {
  const g = state.game;
  if (!g || !g.canLaunch()) return false;
  const wasWon = g.meta.won;
  ui.modals.close();
  if (!g.launch()) return false;
  audio.ui('launch');
  if (!wasWon && g.meta.won) ui.modals.win();
  ui.modals.later(() => ui.modals.launchSeq(g.meta.planet, g.meta.endless));
  save();
  return true;
}

ui.onDiveEnd = (e) => {
  releaseAll();
  save();
  const h = e.haul || state.game.lastHaul;
  const reasonBanner = { wreck: ['HULL BREACHED', 'Half the cargo is lost', 'bad'], fuel: ['TANK DRY', 'Emergency winch: part of the cargo is lost', 'bad'], surface: ['SURFACING', '', ''] }[h?.reason];
  if (reasonBanner && h.reason !== 'surface') ui.banner(...reasonBanner);
  state.pendingHaul = !!h; // no new dive until the haul modal is up
  // A cracked core plays its sequence on the canvas first (scene.crackMs), then hands off to the modal.
  const wait = SPEED > 1 ? 250 : h?.reason === 'core' ? scene.crackMs() : h?.reason === 'surface' ? 350 : 900;
  setTimeout(() => {
    state.pendingHaul = false;
    if (!h) return;
    ui.modals.haul(h, () => {
      ui.refreshBase(true);
      if (h.cracked) ui.modals.later(() => ui.modals.crack(h));
    });
  }, wait);
};
// The cracked chamber stays on the canvas (and the dive HUD stays up) until the crack sequence ends;
// after that the chamber holds behind the modals, and the base view returns once they close.
scene.crackHold = () => ui.modals.open || state.pendingHaul;
ui.holdDive = () => scene.crackActive();

// ---------------------------------------------------------------- input
const held = []; // [{src, dir}] in press order; the last one wins
function applyInput() {
  const g = state.game;
  const dir = held.length ? held[held.length - 1].dir : null;
  if (g && g.phase === 'dive') g.setInput(dir);
  for (const b of document.querySelectorAll('[data-dir]')) b.classList.toggle('held', b.dataset.dir === dir);
}
function press(src, dir) {
  const i = held.findIndex((h) => h.src === src);
  if (i >= 0) { if (held[i].dir === dir) return; held.splice(i, 1); }
  held.push({ src, dir });
  applyInput();
}
function release(src) {
  const i = held.findIndex((h) => h.src === src);
  if (i < 0) return;
  held.splice(i, 1);
  applyInput();
}
function releaseAll() { held.length = 0; applyInput(); state.game?.setInput(null); }

for (const b of document.querySelectorAll('[data-dir]')) {
  const src = `pad-${b.dataset.dir}`;
  b.addEventListener('pointerdown', (ev) => { ev.preventDefault(); audio.unlock(); press(src, b.dataset.dir); });
  b.addEventListener('mousedown', (ev) => { if (!held.some((h) => h.src === src)) { ev.preventDefault(); press(src, b.dataset.dir); } });
  for (const t of ['pointerup', 'pointerleave', 'pointercancel', 'mouseup', 'lostpointercapture']) b.addEventListener(t, () => release(src));
  b.addEventListener('contextmenu', (ev) => ev.preventDefault());
}
window.addEventListener('blur', releaseAll);

// Hold on the canvas: drill toward the side of the pod you are pressing.
const canvas = $('scene');
let canvasPtr = null;
function canvasDir(ev) {
  const g = state.game;
  if (!g?.dive) return null;
  const r = canvas.getBoundingClientRect();
  const s = scene.cssScale || r.width / 480;
  const px = (g.dive.pod.fx * C + C / 2) * s, py = (g.dive.pod.fy * C + C / 2 - (scene.camY || 0)) * s;
  const dx = ev.clientX - r.left - px, dy = ev.clientY - r.top - py;
  if (Math.abs(dx) < C * s * 0.6 && Math.abs(dy) < C * s * 0.6) return 'down';
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
}
canvas.addEventListener('pointerdown', (ev) => {
  if (state.game?.phase !== 'dive' || ui.modals.open) return;
  canvasPtr = ev.pointerId;
  canvas.setPointerCapture?.(ev.pointerId);
  const d = canvasDir(ev); if (d) press('canvas', d);
});
canvas.addEventListener('pointermove', (ev) => { if (canvasPtr === ev.pointerId) { const d = canvasDir(ev); if (d) press('canvas', d); } });
for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, () => { canvasPtr = null; release('canvas'); });

const KEYDIR = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', ArrowDown: 'down', KeyS: 'down', ArrowUp: 'up', KeyW: 'up' };
// Keys: Enter or Space dives from the pad whatever has focus (a clicked card never eats it), Enter or
// Space presses the main button of the haul, intro and offline cards, so no mouse trip between dives.
const QUICK_MODALS = new Set(['haul', 'intro', 'offline', 'launch', 'win', 'title']);
function typing(t) { return t?.tagName === 'INPUT' || t?.tagName === 'TEXTAREA' || t?.isContentEditable; }
document.addEventListener('keydown', (ev) => {
  audio.unlock();
  if (typing(ev.target)) return;
  if (ev.code === 'KeyM') { toggleMute(); return; }
  const go = ev.code === 'Enter' || ev.code === 'NumpadEnter' || ev.code === 'Space';
  if (ui.modals.open) {
    if (ev.code === 'Escape') { ev.preventDefault(); ui.modals.escape(); return; }
    if (go && QUICK_MODALS.has(ui.modals.current.kind)) {
      ev.preventDefault();
      if (ev.repeat) return;
      const btn = $('modalCard').querySelector('[data-act="continue"]') || $('modalCard').querySelector('.btn.big');
      btn?.click();
      document.activeElement?.blur?.();
    }
    return;
  }
  const g = state.game;
  if (!g || state.phase !== 'play') return;
  if (g.phase === 'dive') {
    if (KEYDIR[ev.code]) { ev.preventDefault(); if (!ev.repeat) press(`key-${ev.code}`, KEYDIR[ev.code]); return; }
    if (ev.code === 'Space') { ev.preventDefault(); if (!ev.repeat) { if (!bomb()) audio.ui('deny'); } return; }
    if (ev.code === 'KeyE') { ev.preventDefault(); surface(); return; }
    if (go) ev.preventDefault();
  } else if (go) {
    ev.preventDefault(); // never let a focused card re-buy itself
    if (ev.repeat) return;
    if (g.canLaunch?.() && !$('launchBtn').hidden && ev.shiftKey) launch(); else if (dive()) pressFlash('diveBtn');
  } else if (KEYDIR[ev.code] || /^(Digit|Numpad)\d$/.test(ev.code)) ev.preventDefault();
});
function pressFlash(id) { const b = $(id); if (!b) return; b.classList.add('pressed'); setTimeout(() => b.classList.remove('pressed'), 120); }
document.addEventListener('keyup', (ev) => { if (KEYDIR[ev.code]) release(`key-${ev.code}`); });

// ---------------------------------------------------------------- clicks
document.addEventListener('pointerdown', () => audio.unlock(), { capture: true });
document.addEventListener('click', (ev) => {
  const t = ev.target.closest('[data-act],[data-buy],[data-perk]');
  if (t && t.tagName === 'BUTTON' && ev.detail > 0) t.blur();
  if (!t) {
    if (ev.target === $('modal') && ui.modals.current?.closable && !['haul', 'crack'].includes(ui.modals.current.kind)) ui.modals.escape();
    return;
  }
  if (t.dataset.buy) { buy(t.dataset.buy); return; }
  if (t.dataset.perk) { buyPerk(t.dataset.perk); return; }
  const act = t.dataset.act;
  switch (act) {
    case 'new':
      audio.ui('click');
      if (readSave() && !FRESH && state.saveEnabled) ui.modals.confirmNew(newGame, showTitle);
      else newGame();
      break;
    case 'yes': ui.modals.current?.onYes?.(); break;
    case 'continue':
      if (ui.modals.current?.kind === 'title') continueGame();
      else ui.modals.cont();
      break;
    case 'close': ui.modals.escape(); break;
    case 'dive': dive(); break;
    case 'surface': surface(); break;
    case 'bomb': if (!bomb()) audio.ui('deny'); break;
    case 'launch': launch(); break;
    case 'codex': if (state.phase === 'play' && !(state.game?.phase === 'dive')) { ui.codexSeen = state.game.meta.artifacts.length + state.game.meta.fossils.length; ui.modals.codex(); } else if (state.game?.phase === 'dive') ui.toast('open-book', 'The codex opens at base.', 'info'); break;
    case 'settings': if (ui.modals.current?.kind !== 'title') { releaseAll(); ui.modals.close(); ui.modals.settings(saveInfo()); } break;
    case 'savehelp': if (state.phase === 'play') { releaseAll(); ui.modals.close(); ui.modals.saveHelp(saveInfo()); } break;
    case 'export': audio.ui('click'); codes.exportCode(); break;
    case 'copy-code': codes.copyBox(); break;
    case 'import': audio.ui('click'); ui.modals.close(); ui.modals.importCode(); break;
    case 'import-go': codes.importCode(); break;
    case 'mute': toggleMute(); break;
    case 'credits': ui.modals.credits(); break;
    case 'reset':
      ui.modals.confirmNew(async () => { state.saveEnabled = false; await saves.clear(); location.href = location.pathname; }, () => {});
      break;
    default: break;
  }
});
document.addEventListener('input', (ev) => {
  if (ev.target.id !== 'volume') return;
  const v = Number(ev.target.value) / 100;
  audio.setVolume(v);
  if (v > 0 && audio.muted) { audio.setMuted(false); syncMute(); }
  $('volTxt').textContent = `${Math.round(v * 100)}%`;
  saveAudio();
});
document.addEventListener('change', (ev) => { if (ev.target.id === 'volume') audio.ui('click'); });

// ---------------------------------------------------------------- layout
const stageWrap = $('stageWrap');
function fit() {
  const col = document.querySelector('.col-left');
  const wide = window.innerWidth > 1100;
  // stacked (narrow) layout: .col-left is display: contents, so measure the stage panel instead
  const cw = (wide ? col.clientWidth : document.querySelector('.stage-panel').clientWidth + 4) - 20;
  let w = cw;
  if (wide) {
    const avail = col.clientHeight - 150 - 14 - 20;
    w = Math.min(cw, Math.floor((avail * 16) / 9));
  }
  w = Math.max(240, w);
  stageWrap.style.width = `${w}px`;
  scene.resize(w - 4, ((w - 4) * 9) / 16, window.devicePixelRatio || 1);
}
window.addEventListener('resize', fit);

// ---------------------------------------------------------------- loop
let last = performance.now();
let acc = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const g = state.game;
  if (g && state.phase === 'play' && !(g.phase === 'dive' && ui.modals.open)) {
    acc += dt * SPEED;
    let n = 0;
    const cap = 12 * SPEED;
    while (acc >= STEP && n < cap) {
      acc -= STEP;
      n++;
      g.step(STEP);
      const ev = g.events;
      scene.handle(ev);
      audio.handle(ev, g);
      ui.handle(ev);
    }
    if (n >= cap) acc = 0;
    saveT += dt;
    if (saveT > (g.phase === 'dive' ? 3 : 5)) save(); // a dive's haul so far is in every save

  }
  ui.frame();
  scene.update(dt);
  scene.draw();
  requestAnimationFrame(frame);
}

// Back on the tab (or back from the browser's page cache): pay the drones for the time away.
function welcomeBack() {
  const g = state.game;
  if (!g || state.phase !== 'play') return;
  const lastSeen = g.meta.lastSeen;
  const secs = (Date.now() - lastSeen) / 1000;
  const credits = secs > 30 ? g.idleEarnings(Date.now()) : 0;
  g.touch(Date.now());
  if (credits > 0) {
    if (g.phase === 'base' && !ui.modals.open) ui.modals.offline(credits, secs);
    else ui.toast('delivery-drone', `Drones earned <b>$${credits.toLocaleString('en-US')}</b> while you were away`, 'good');
    save();
  }
}
document.addEventListener('visibilitychange', () => {
  if (!state.game || state.phase !== 'play') return;
  if (document.hidden) { releaseAll(); save(); return; }
  welcomeBack();
});
window.addEventListener('pagehide', () => { save(); });
window.addEventListener('beforeunload', () => { save(); });
window.addEventListener('pageshow', (ev) => { if (ev.persisted) welcomeBack(); });
window.addEventListener('freeze', () => { save(); });

// ---------------------------------------------------------------- boot
await Promise.all([document.fonts.ready.catch(() => {}), saves.load().catch(() => null)]);
const boot = new Game({ seed: SEED ?? 1 });
scene.setGame(boot);
ui.setGame(boot);
state.game = null;
document.body.dataset.phase = 'title';
syncMute();
fit();
requestAnimationFrame(() => { fit(); });
{ const ro = new ResizeObserver(() => fit()); ro.observe(document.querySelector('.col-left')); ro.observe(document.querySelector('.stage-panel')); }
showTitle();
requestAnimationFrame(frame);

// Hooks for the browser smoke test (tests/smoke.mjs). Keep these.
window.__pw = {
  get game() { return state.game || boot; },
  state, saves, save, codes, start: newGame, cont: (obj) => continueGame(obj), dive, buy, buyPerk, surface, bomb, launch, ui, scene, audio,
  setInput: (dir) => state.game?.setInput(dir),
};
document.body.dataset.ready = '1';
