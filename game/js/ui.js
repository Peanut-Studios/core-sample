// The page around the canvas: top bar, dive HUD, side panel, banners, toasts, tooltips.
// The base side (tree, perks, planet card) lives in ui-shop.js, the modals in ui-modals.js.
import { PLANETS, TILES, ARTIFACTS, FOSSILS, UPGRADES, PERKS, WORLD, TEXT } from './data.js';
import { $, esc, ci, iconSvg, fmt, money, clock, clamp, inkCls, hydrateIcons, applyTheme } from './ui-util.js';
import { Shop } from './ui-shop.js';
import { Modals } from './ui-modals.js';

const MPR = WORLD.metresPerRow || 2;
const SURF = WORLD.surfaceRows ?? 3;
const DIR_ROT = { right: 0, down: 90, left: 180, up: 270 };

export class UI {
  constructor({ audio, speed = 1 } = {}) {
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
    this.setPhase(document.body.dataset.phase === 'title' ? 'title' : g.phase);
    this.tickTopbar();
    if (g.phase === 'dive' && g.dive) this.renderHud(g.dive);
    else this.shop.refresh();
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
    const rt = rate >= 10 ? `${fmt(rate)}/s` : `${rate.toFixed(1)}/s`;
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
      set('core', Math.round((hp / max) * 500), () => {
        this.renderGoal(d, p);
        $('hudCore').querySelector('.bar i').style.width = `${clamp(hp / max, 0, 1) * 100}%`;
        $('hudCore').querySelector('b').textContent = `CORE ${Math.max(0, Math.ceil((hp / max) * 100))}%`;
      });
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
    $('goalHp').textContent = cracked ? 'CRACKED' : `${Math.ceil(pct * 100)}%`;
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
        case 'dive-start': this.setPhase('dive'); this._cargoPrev = 0; break;
        case 'ore': this._flashOre = e.ore; break;
        case 'cargo-full': if (!this.diveFlags.full) { this.diveFlags.full = true; this.banner('CARGO FULL', 'Head deeper for better ore, or surface', 'bad'); } break;
        case 'depth-record': if (!this.diveFlags.rec) { this.diveFlags.rec = true; this.banner(`NEW RECORD`, `${e.depth} m on ${PLANETS[this.game.meta.planet].name}`); } break;
        case 'low-fuel': this.banner('LOW FUEL', 'Surface soon or find a fuel cell', 'bad'); break;
        case 'low-hull': this.toast('broken-shield', 'Hull critical. Surface to keep the haul.', 'bad'); break;
        case 'hurt': case 'gas': this.hit('meterHull'); break;
        case 'heat': if (!this._heatT || performance.now() - this._heatT > 600) { this._heatT = performance.now(); this.hit('meterHull'); } break;
        case 'bomb': this.hit('bombBtn', 'used'); break;
        case 'core-hit': this.hit('hudCore'); break;
        case 'core-crack': this.banner('CORE CRACKED', PLANETS[e.planet]?.name?.toUpperCase() || ''); break;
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

export { esc, ci };
