// The page around the canvas: top bar, dive HUD, side panel, banners, toasts, tooltips.
// The base side (tree, perks, planet card) lives in ui-shop.js, the modals in ui-modals.js.
import { PLANETS, TILES, ARTIFACTS, FOSSILS, UPGRADES, PERKS, WORLD, TEXT, CRITTERS } from './data.js';
import { $, esc, ci, iconSvg, fmt, money, clock, clamp, inkCls, hydrateIcons, applyTheme, corePct, rateText } from './ui-util.js';
import { Hints } from './ui-hints.js';
import { Shop } from './ui-shop.js';
import { Modals } from './ui-modals.js';

const MPR = WORLD.metresPerRow || 2;
const SURF = WORLD.surfaceRows ?? 3;
const DIR_ROT = { right: 0, down: 90, left: 180, up: 270 };

export class UI {
  constructor({ audio, speed = 1, fresh = false } = {}) {
    this.game = null;
    this.audio = audio;
    this.speed = speed;
    this.shop = new Shop(this);
    this.modals = new Modals(this);
    this.shown = { credits: 0, shards: 0 };
    this.hudSig = {};
    this.planetShown = -1;
    this.tipIdx = Math.floor(Math.random() * TEXT.tips.length);
    this.diveFlags = {};
    this.coreBar = { shown: null, trail: null, kick: 0, hold: 0, last: 0 };
    this.holdDive = null; // () => bool: keep the dive HUD up after the dive ended (the core crack sequence)
    this.hints = new Hints(this, { fresh });
    this.lastHurt = null; // { source, t }: what hit the pod last (names the wreck when the rules do not)
    this.noteT = {};
    hydrateIcons();
    $('brandIco').innerHTML = iconSvg('planet-core', 'a') + iconSvg('drill', 'b');
    this.initTooltips();
  }

  setGame(game) {
    this.game = game;
    this.shown.credits = game.meta.credits;
    this.shown.shards = game.meta.shards;
    this.planetShown = -1;
    this.codexSeen = game.meta.artifacts.length + game.meta.fossils.length;
    this.shop.build();
    this.syncPlanet();
    this.setPhase(game.phase);
    this.refreshBase(true);
  }

  setPhase(phase) {
    if (document.body.dataset.phase === phase) return;
    document.body.dataset.phase = phase;
    $('sideBase').hidden = phase === 'dive';
    $('sideDive').hidden = phase !== 'dive';
    this.hideTip?.();
    if (phase !== 'dive') { this.hints.reset(); $('stageNote')?.classList.remove('on'); $('fuelWarn')?.classList.remove('on'); }
    if (phase === 'dive') {
      this.hudSig = {}; this.diveFlags = {}; $('haulLive').innerHTML = '';
      if (window.innerWidth <= 1100) window.scrollTo({ top: 0 });
    }
    if (phase === 'base') this.refreshBase(true);
  }

  syncPlanet() {
    const pi = this.game.meta.planet;
    if (pi === this.planetShown) return;
    this.planetShown = pi;
    applyTheme(pi);
    const p = PLANETS[pi];
    $('planetName').textContent = p.name;
    $('planetNo').textContent = `${pi + 1}/${PLANETS.length}`;
    const total = p.depth;
    $('gaugeBands').innerHTML = p.bands.map((b) => `<i style="flex-grow:${b.to - b.from}" title="${esc(b.name)}"></i>`).join('');
    void total;
  }

  // ---------------------------------------------------------------- per frame
  frame() {
    const g = this.game;
    if (!g) return;
    this.syncPlanet();
    this.setPhase(document.body.dataset.phase === 'title' ? 'title' : g.phase === 'base' && this.holdDive?.() ? 'dive' : g.phase);
    this.tickTopbar();
    if (g.phase === 'dive' && g.dive) this.renderHud(g.dive);
    else this.shop.refresh();
    this.tickCoreBar();
  }

  // The dive's core bar, eased every frame: the fill glides to the real HP, a pale trailing segment
  // shows the damage just dealt and catches up after a short hold, and the icon gets a small kick
  // per hit. Only transforms and one text node change, and the text only when the integer changes.
  tickCoreBar() {
    const cb = this.coreBar, now = performance.now();
    const dt = Math.min(0.1, cb.last ? (now - cb.last) / 1000 : 0);
    cb.last = now;
    const g = this.game, m = g.meta, pi = g.dive?.planet ?? g.lastDive?.planet ?? m.planet;
    const max = g.dive?.coreMax || m.coreMax?.[pi] || PLANETS[pi]?.core?.hp || 1;
    const target = clamp((m.coreHp[pi] ?? max) / max, 0, 1);
    const el = $('hudCore');
    if (!el.classList.contains('on')) { cb.shown = cb.trail = target; cb.kick = 0; return; }
    if (cb.shown == null || target > cb.shown + 0.02) cb.shown = cb.trail = target; // a new dive or a reload: snap
    cb.shown += (target - cb.shown) * (1 - Math.exp(-dt * 14));
    if (Math.abs(target - cb.shown) < 1e-4) cb.shown = target;
    cb.hold = Math.max(0, cb.hold - dt);
    if (cb.hold <= 0) cb.trail += (cb.shown - cb.trail) * (1 - Math.exp(-dt * 5));
    if (cb.trail < cb.shown) cb.trail = cb.shown;
    cb.kick = Math.max(0, cb.kick - dt * 6);
    if (!cb.els) cb.els = { fill: el.querySelector('.fill'), trail: el.querySelector('.trail'), flash: el.querySelector('.flash'), pct: el.querySelector('#hudCorePct') };
    const { fill, trail, flash, pct } = cb.els;
    fill.style.transform = `scaleX(${cb.shown.toFixed(4)})`;
    trail.style.transform = `scaleX(${cb.trail.toFixed(4)})`;
    flash.style.opacity = (cb.kick * 0.35).toFixed(3);
    flash.style.transform = `scaleX(${cb.shown.toFixed(4)})`;
    el.style.setProperty('--kick', (1 + cb.kick * 0.18).toFixed(3));
    const txt = `${corePct(m.coreHp[pi] ?? max, max)}%`;
    if (cb.txt !== txt) { cb.txt = txt; pct.textContent = txt; }
  }

  tickTopbar() {
    const m = this.game.meta;
    for (const k of ['credits', 'shards']) {
      const target = m[k];
      let s = this.shown[k];
      if (s !== target) {
        const diff = target - s;
        s = Math.abs(diff) < 1 ? target : s + diff * 0.18 + Math.sign(diff) * 0.5;
        if ((diff > 0 && s > target) || (diff < 0 && s < target)) s = target;
        this.shown[k] = s;
      }
      const txt = fmt(Math.round(this.shown[k]));
      const el = $(k);
      if (el.textContent !== txt) el.textContent = txt;
    }
    $('chipShards').classList.toggle('has', m.shards > 0);
    const best = `${m.bestDepth[m.planet] || 0} m`;
    if ($('bestDepth').textContent !== best) $('bestDepth').textContent = best;
    const rate = this.game.droneRate ? this.game.droneRate() : 0;
    const rt = rateText(rate);
    if ($('droneRate').textContent !== rt) $('droneRate').textContent = rt;
    $('chipDrones').hidden = rate <= 0;
    const codex = m.artifacts.length + m.fossils.length;
    const badge = this.codexSeen != null && codex > this.codexSeen ? `${codex - this.codexSeen}` : '';
    if ($('codexBadge').textContent !== badge) $('codexBadge').textContent = badge;
    if (this.codexSeen == null) this.codexSeen = codex;
  }

  // ---------------------------------------------------------------- dive HUD
  renderHud(d) {
    const g = this.game, m = g.meta, p = PLANETS[d.planet ?? m.planet];
    const set = (key, val, fn) => { if (this.hudSig[key] !== val) { this.hudSig[key] = val; fn(val); } };
    const prevBest = d.prevBest ?? m.bestDepth[m.planet] ?? 0;
    set('depth', d.depth, (v) => { $('hudDepth').textContent = v; });
    const rec = d.maxDepth > prevBest && prevBest > 0;
    set('dsub', `${rec}|${Math.max(prevBest, d.maxDepth)}`, () => {
      const sub = $('hudDepthSub');
      sub.textContent = rec ? `RECORD ${d.maxDepth} m` : `BEST ${prevBest} m`;
      sub.classList.toggle('rec', rec);
    });
    const total = p.depth * MPR;
    const gh = $('hudGauge').clientHeight || 1;
    set('gpod', Math.round(clamp(d.depth / total, 0, 1) * gh), (v) => { $('gaugePod').style.top = `${v}px`; });
    set('gbest', Math.round(clamp(prevBest / total, 0, 1) * gh), (v) => { $('gaugeBest').style.top = `${v - 2}px`; $('gaugeBest').hidden = prevBest <= 0; });

    const fuelPct = clamp(d.fuel / d.fuelMax, 0, 1);
    set('fuel', Math.round(fuelPct * 400), () => {
      $('meterFuel').querySelector('.bar i').style.width = `${fuelPct * 100}%`;
      $('meterFuel').querySelector('b').textContent = Math.ceil(d.fuel);
      $('meterFuel').classList.toggle('low', fuelPct <= 0.2);
      $('fuelWarn').classList.toggle('on', fuelPct <= 0.2 && d.fuel > 0);
      if (fuelPct <= 0.55) this.hints.show('surface');
    });
    const hullPct = clamp(d.hull / d.hullMax, 0, 1);
    set('hull', Math.round(hullPct * 400), () => {
      $('meterHull').querySelector('.bar i').style.width = `${hullPct * 100}%`;
      $('meterHull').querySelector('b').textContent = Math.ceil(d.hull);
      $('meterHull').classList.toggle('low', hullPct <= 0.25);
    });
    set('cargo', `${d.cargoCount}/${d.cargoMax}`, (v) => this.renderCargo(d, v));
    // core bar once the pod is near the core chamber
    const near = d.pod.y >= SURF + p.depth - 8 || d.coreHit > 0;
    set('coreOn', near, (v) => $('hudCore').classList.toggle('on', v));
    if (near) {
      const max = d.coreMax || p.core.hp, hp = m.coreHp[m.planet] ?? max;
      set('core', Math.round((hp / max) * 500), () => this.renderGoal(d, p));
    }
    set('goal0', 1, () => this.renderGoal(d, p));
    set('time', Math.floor(d.time), (v) => { $('diveTime').textContent = clock(v); });
    set('bombs', d.bombs, (v) => { $('bombCount').textContent = v; $('bombBtn').disabled = v <= 0; });
    set('dir', d.pod.dir, (v) => { $('dpad').querySelector('.pad-core').style.setProperty('--rot', `${DIR_ROT[v] ?? 90}deg`); });
    const sig = `${JSON.stringify(d.cargo)}|${d.found.crates}|${d.bounty}|${d.found.fossils.length}|${d.found.artifacts.length}|${d.found.fuelCells}`;
    set('haul', sig, () => this.renderHaulLive(d));
    set('stats', `${d.maxDepth}|${Math.floor(d.cells / 1)}|${d.found.fuelCells}`, () => {
      $('diveStats').innerHTML = `<div>MAX DEPTH<b>${d.maxDepth} m</b></div><div>CELLS<b>${fmt(d.cells || 0)}</b></div><div class="total">HAUL<b>${money(this.haulValue(d))}</b></div>`;
    });
  }

  renderGoal(d, p) {
    const m = this.game.meta, max = d.coreMax || p.core.hp, hp = m.coreHp[m.planet] ?? max;
    const pct = clamp(hp / max, 0, 1);
    $('diveGoal').querySelector('.bar i').style.width = `${pct * 100}%`;
    const cracked = !!m.cracked[m.planet] || hp <= 0;
    $('diveGoal').classList.toggle('cracked', cracked);
    if (cracked) $('diveGoal').querySelector('.bar i').style.width = '100%';
    $('goalHp').textContent = cracked ? 'CRACKED' : `${corePct(hp, max)}%`;
    $('goalName').textContent = `${p.name.toUpperCase()} CORE`;
    $('goalDepth').textContent = `${p.depth * MPR} m down`;
  }

  haulValue(d) {
    const mult = d.stats?.oreMult ?? 1;
    let v = 0;
    for (const [id, n] of Object.entries(d.cargo)) v += Math.round(n * (TILES[id]?.value ?? 1) * mult);
    return v + (d.found.crates || 0) + (d.found.fossilCredits || 0) + (d.bounty || 0);
  }

  renderCargo(d, txt) {
    $('cargoCount').textContent = txt;
    $('hudCargo').classList.toggle('full', d.cargoCount >= d.cargoMax);
    const ids = Object.keys(d.cargo).sort((a, b) => (TILES[b].value ?? 0) - (TILES[a].value ?? 0));
    const MAXI = 24;
    let html = '', n = 0;
    for (const id of ids) for (let i = 0; i < d.cargo[id] && n < MAXI; i++, n++) html += ci(TILES[id]?.icon || 'ore', inkCls(id));
    if (d.cargoCount > MAXI) html += `<span class="more">+${d.cargoCount - MAXI}</span>`;
    const el = $('cargoSlots');
    el.innerHTML = html;
    const prev = this._cargoPrev || 0;
    if (d.cargoCount > prev && el.lastElementChild) el.querySelectorAll('.ci')[Math.min(n, MAXI) - 1]?.classList.add('new');
    this._cargoPrev = d.cargoCount;
  }

  renderHaulLive(d) {
    const mult = d.stats?.oreMult ?? 1;
    const rows = [];
    const ids = Object.keys(d.cargo).sort((a, b) => (TILES[b].value ?? 0) - (TILES[a].value ?? 0));
    for (const id of ids) rows.push(`<div class="hrow" data-ore="${id}">${ci(TILES[id]?.icon || 'ore', inkCls(id))}<span>${esc(TILES[id]?.name || id)}</span><span class="n">x${d.cargo[id]}</span><span class="v">${money(Math.round(d.cargo[id] * (TILES[id]?.value ?? 1) * mult))}</span></div>`);
    if (d.found.crates) rows.push(`<div class="hrow found">${ci('wooden-crate', 'b')}<span>Supply crates</span><span class="n"></span><span class="v">${money(d.found.crates)}</span></div>`);
    if (d.bounty) rows.push(`<div class="hrow found">${ci('leeching-worm', 'a')}<span>Bounties</span><span class="n"></span><span class="v">${money(d.bounty)}</span></div>`);
    for (const id of d.found.fossils) { const f = FOSSILS.find((x) => x.id === id); rows.push(`<div class="hrow found">${ci(f?.icon || 'ammonite-fossil', 'a')}<span>${esc(f?.name || 'Fossil')}</span><span class="n">NEW</span><span class="v"></span></div>`); }
    for (const id of d.found.artifacts) { const a = ARTIFACTS.find((x) => x.id === id); rows.push(`<div class="hrow found">${ci(a?.icon || 'glowing-artifact', 'b')}<span>${esc(a?.name || 'Artifact')}</span><span class="n">RELIC</span><span class="v"></span></div>`); }
    $('haulLive').innerHTML = rows.length ? rows.join('') : `<div class="haul-empty">${ci('ore', 'd')}<br>Nothing yet. Ore, crates, fossils and relics show up here.</div>`;
    if (this._flashOre) { $('haulLive').querySelector(`[data-ore="${this._flashOre}"]`)?.classList.add('flash'); this._flashOre = null; }
  }

  // ---------------------------------------------------------------- base side
  refreshBase(full = false) {
    if (!this.game) return;
    this.shop.refresh(full);
    this.shop.renderPlanet();
    this.shop.renderGo();
    if (full) this.nextTip();
  }
  nextTip() {
    const tips = TEXT.tips;
    this.tipIdx = (this.tipIdx + 1) % tips.length;
    $('stageBase').innerHTML = `<div class="tipcard"><b>TIP</b>${esc(tips[this.tipIdx])}</div>`;
  }

  // ---------------------------------------------------------------- events
  handle(events) {
    if (!events || !events.length || !this.game) return;
    for (const e of events) {
      switch (e.type) {
        case 'dive-start': this.setPhase('dive'); this._cargoPrev = 0; this.lastHurt = null; this._dugN = 0; this._upN = 0; this.hints.show('drill', { delay: 500 }); break;
        case 'dug': if (++this._dugN === 5) { this.hints.hide('drill'); this.hints.show('sideways'); } break;
        case 'move': if (e.dir === 'up' && ++this._upN === 2) this.hints.show('hover'); break;
        case 'core-wake': this.hints.show('core'); break;
        case 'blocked': this.onBlocked(e); break;
        case 'ore': this._flashOre = e.ore; break;
        case 'cargo-full': if (!this.diveFlags.full) { this.diveFlags.full = true; this.banner('CARGO FULL', 'Head deeper for better ore, or surface', 'bad'); } break;
        case 'depth-record': if (!this.diveFlags.rec) { this.diveFlags.rec = true; this.banner(`NEW RECORD`, `${e.depth} m on ${PLANETS[this.game.meta.planet].name}`); } break;
        case 'low-fuel': this.hit('fuelWarn', 'pulse'); break; // the tag at the fuel bar, never over the ground
        case 'low-hull': this.toast('broken-shield', 'Hull critical. Surface to keep the haul.', 'bad'); break;
        case 'hurt': case 'gas': this.hit('meterHull'); this.lastHurt = { source: e.source || (e.type === 'gas' ? 'gas' : null), t: performance.now() }; if (e.critter) this.hints.show('critter'); break;
        case 'heat': this.lastHurt = { source: 'heat', t: performance.now() }; if (!this._heatT || performance.now() - this._heatT > 600) { this._heatT = performance.now(); this.hit('meterHull'); } break;
        case 'bomb': this.hit('bombBtn', 'used'); break;
        case 'core-hit': this.coreBar.kick = 1; this.coreBar.hold = 0.35; break;
        case 'core-crack': { const name = PLANETS[e.planet]?.name?.toUpperCase() || ''; setTimeout(() => this.banner('CORE CRACKED', name, 'high'), this.speed > 1 ? 0 : 380); break; } // stamps in after the hit-stop
        case 'fossil': { const f = FOSSILS.find((x) => x.id === e.id); this.toast(f?.icon || 'ammonite-fossil', `Fossil found: <b>${esc(f?.name || e.id)}</b>`, 'good'); break; }
        case 'artifact': { const a = ARTIFACTS.find((x) => x.id === e.id); this.toast(a?.icon || 'glowing-artifact', `Artifact: <b>${esc(a?.name || e.id)}</b>`, 'info'); this.banner('ARTIFACT', a?.name || ''); break; }
        case 'buy': {
          const u = UPGRADES.find((x) => x.id === e.id);
          this.shop.pop(`[data-buy="${e.id}"]`);
          this.bump('chipCredits', 'spend');
          this.toast(u?.icon || 'spanner', `<b>${esc(u?.name || e.id)}</b> level ${e.level}`, 'good');
          this.shop.refresh(true);
          break;
        }
        case 'perk': {
          const p = PERKS.find((x) => x.id === e.id);
          this.shop.pop(`[data-perk="${e.id}"]`);
          this.bump('chipShards', 'spend');
          this.toast(p?.icon || 'crystal-growth', `Core Tech: <b>${esc(p?.name || e.id)}</b> ${e.level}`, 'info');
          this.shop.refresh(true);
          break;
        }
        case 'drone-income': this.bump('chipCredits'); break;
        case 'dive-end': this.onDiveEnd?.(e); break;
        case 'win': case 'launch': this.planetShown = -1; this.syncPlanet(); this.shop.build(); this.refreshBase(true); break;
        default: break;
      }
    }
  }

  // Pushing into something the drill cannot cut. Bedrock (reason 'tier') says so in a small note at the
  // top of the stage (rate limited) and flashes the BOMB button when there are bombs to throw.
  onBlocked(e) {
    const d = this.game.dive;
    const kind = TILES[e.tile]?.kind;
    const reason = e.reason || (kind === 'bedrock' ? 'tier' : kind === 'lava' ? 'lava' : null);
    if (reason === 'lava') {
      this.note('lava', `${ci('lava')}<span><b>LAVA</b> never breaks, not even to a bomb. It burns while you touch it: go around.</span>`);
      return;
    }
    if (reason !== 'tier') return;
    const need = needText(e.need ?? TILES[e.tile]?.tier);
    const bombs = d?.bombs > 0;
    this.note('bedrock', `${ci('stone-block')}<span><b>BEDROCK</b> needs ${esc(need)} or a bomb${bombs ? ' <kbd>SPACE</kbd>' : ''}</span>`);
    if (bombs) this.hit('bombBtn', 'teach');
    else this.hints.show('bedrock');
  }
  // A short note at the top edge of the stage. The same key shows at most once per 4 s.
  note(key, html, ms = 2600) {
    const now = performance.now();
    if (this.noteT[key] && now - this.noteT[key] < 4000) return;
    this.noteT[key] = now;
    const el = $('stageNote');
    if (!el) return;
    el.innerHTML = html;
    el.classList.remove('on'); void el.offsetWidth; el.classList.add('on');
    clearTimeout(this._noteTimer);
    this._noteTimer = setTimeout(() => el.classList.remove('on'), ms / Math.max(1, this.speed));
  }
  // What wrecked the pod, in a few words (lastHaul.wreckCause from the rules, else the last hit seen).
  wreckCause(h) {
    return causeText(h?.wreckCause ?? this.lastHurt?.source);
  }

  hit(id, cls = 'hit') {
    const el = $(id);
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }
  bump(id, cls = 'bump') { this.hit(id, cls); }

  banner(text, sub = '', kind = '') {
    const el = $('banner');
    el.className = `banner ${kind}`;
    el.innerHTML = `<div class="bn"><span class="riso" data-text="${esc(text)}">${esc(text)}</span>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
    void el.offsetWidth;
    el.classList.add('show');
  }

  toast(icon, html, kind = '') {
    const box = $('toasts');
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.innerHTML = `${ci(icon)}<span>${html}</span>`;
    box.appendChild(el);
    while (box.children.length > 4) box.firstChild.remove();
    setTimeout(() => el.remove(), 2900);
    this.audio?.ui('toast');
  }

  // ---------------------------------------------------------------- tooltips
  initTooltips() {
    const tip = $('tip');
    let cur = null;
    const place = (x, y) => {
      const w = tip.offsetWidth, h = tip.offsetHeight;
      let left = x + 16, top = y + 18;
      if (left + w > window.innerWidth - 8) left = x - w - 12;
      if (top + h > window.innerHeight - 8) top = y - h - 12;
      tip.style.left = `${Math.max(8, left)}px`;
      tip.style.top = `${Math.max(8, top)}px`;
    };
    document.addEventListener('pointermove', (ev) => {
      if (ev.pointerType === 'touch') return;
      const el = ev.target.closest?.('[data-tip]');
      if (!el) { if (cur) { tip.classList.remove('on'); cur = null; } return; }
      if (el !== cur || el.dataset.tipLive) {
        cur = el;
        const t = el.dataset.tip;
        tip.innerHTML = t.startsWith('@') ? this.shop.tip(t.slice(1)) : t;
        tip.classList.add('on');
      }
      place(ev.clientX, ev.clientY);
    });
    document.addEventListener('pointerdown', () => { if (cur && cur.dataset.tip?.startsWith('@')) { tip.innerHTML = this.shop.tip(cur.dataset.tip.slice(1)); } });
    this.hideTip = () => { tip.classList.remove('on'); cur = null; };
    this.retip = () => { if (cur && cur.isConnected && cur.dataset.tip?.startsWith('@')) tip.innerHTML = this.shop.tip(cur.dataset.tip.slice(1)); };
  }
}

function needText(need) {
  if (need == null) return 'a better drill';
  if (typeof need === 'number') {
    const u = UPGRADES.find((x) => x.stat === 'drillTier' && x.id && tierOf(x) === need);
    return u ? `the ${u.name}` : `drill tier ${need}`;
  }
  const u = UPGRADES.find((x) => x.id === need);
  return u ? `the ${u.name}` : String(need);
}
// Tier a drill-tier upgrade unlocks: Diamond 2, Plasma 3, Core Bit 4 (order in the tree).
function tierOf(u) {
  const tiers = UPGRADES.filter((x) => x.stat === 'drillTier').sort((a, b) => a.pos[1] - b.pos[1]);
  return tiers.indexOf(u) + 2;
}
const CAUSES = { gas: 'a gas pocket', heat: 'lava heat', lava: 'lava heat', acid: 'acid', spores: 'spores', spore: 'spores', critter: 'a critter', fall: 'a fall', bomb: 'your own bomb' };
export function causeText(src) {
  if (!src) return null;
  if (typeof src === 'object') src = src.source || src.type || src.id;
  if (CAUSES[src]) return CAUSES[src];
  const c = CRITTERS?.[src];
  if (c?.name) return `a ${c.name.toLowerCase()}`;
  const t = TILES[src];
  if (t?.name) return t.name.toLowerCase();
  return String(src).replace(/-/g, ' ');
}

export { esc, ci };
